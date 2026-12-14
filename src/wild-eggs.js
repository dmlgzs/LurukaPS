import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/wild-egg-pickup-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { eggRewardDefinition } from './eggs.js'
import { constrainedEggPools } from './egg-pools.js'
import { petModelEligibility } from './pet-model-eligibility.js'
import { validateHatchEffects } from './hatch-effects.js'

const models = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0
function requirePolicy() {
    ensure(
        policy.version === 1 &&
            typeof policy.enabled === 'boolean' &&
            policy.officiallyVerified === false &&
            policy.mode === 'direct-worldItemId-then-full-prefab-path' &&
            policy.selection === 'uniform-per-egg-config' &&
            policy.quantity === 1 &&
            policy.legacyHistoryBackfill === false &&
            policy.invalidPool === 'diagnose-and-reject-without-reweighting' &&
            policy.progress === 'successful-world-object-egg-award-only' &&
            policy.locationFilters === 'zero-only',
        'Invalid LOCAL wild egg pickup policy',
        ErrorCode.GameConfig,
    )
    return policy.enabled
}
function diagnose(spawner, resource, reason) {
    const key = `${spawner}:${resource}:${reason}`
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 128) warned.delete(warned.values().next().value)
    try {
        console.warn('[wild-egg] ' + JSON.stringify({ spawner, resource, reason, policy: 'LOCAL' }))
    } catch {
        // Preserve the original source/configuration rejection if logging fails.
    }
}
const fullPath = (row) =>
    String(row?.resPath ?? '')
        .split(',')[0]
        .replaceAll('\\', '/')
        .toLowerCase()
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const resources = new Map(tables.get('world_item').map((row) => [row.id, row])),
        direct = new Map(),
        visual = new Map(),
        ids = new Set()
    for (const egg of tables.get('pet_egg')) {
        ensure(
            positive(egg.id) && !ids.has(egg.id),
            'Invalid or duplicate wild egg definition identity',
            ErrorCode.GameConfig,
        )
        ids.add(egg.id)
        if (!(egg.worldItemId > 0)) continue // Current display index also omits non-world definitions.
        const byId = direct.get(egg.worldItemId) ?? []
        byId.push(egg.id)
        direct.set(egg.worldItemId, byId)
        const path = fullPath(resources.get(egg.worldItemId))
        if (!path) continue
        const byPath = visual.get(path) ?? []
        byPath.push(egg.id)
        visual.set(path, byPath)
    }
    const result = { resources, direct, visual, validated: new Set() }
    models.set(tables, result)
    return result
}
export function wildEggCandidatePool(tables, spawner) {
    ensure(requirePolicy(), 'LOCAL wild egg pickup is disabled', ErrorCode.FunctionClosed)
    ensure(spawner?.objectType === 31 && positive(spawner.id), 'Not a wild egg source', ErrorCode.InvalidArgument)
    const data = model(tables),
        resource = data.resources.get(spawner.resourceId),
        direct = data.direct.get(spawner.resourceId),
        pool = direct?.length ? direct : data.visual.get(fullPath(resource)),
        basis = direct?.length ? 'direct-worldItemId' : 'full-prefab-path'
    if (!resource || !fullPath(resource) || !pool?.length) {
        diagnose(
            spawner.id,
            spawner.resourceId,
            !resource || !fullPath(resource) ? 'missing-world-resource' : 'no-current-egg-candidate',
        )
        ensure(resource && fullPath(resource), 'Wild egg world resource is unavailable', ErrorCode.GameConfig)
        ensure(false, 'Wild egg source has no supported LOCAL candidates', ErrorCode.FunctionClosed)
    }
    for (const id of pool) {
        if (data.validated.has(id)) continue
        try {
            eggRewardDefinition(tables, id)
            const species = constrainedEggPools(tables, id).groups.flatMap((group) => group.candidates)
            ensure(
                species.every((pet) => petModelEligibility(tables, pet.id).eligible),
                'Wild egg base species model is unavailable',
                ErrorCode.GameConfig,
            )
            validateHatchEffects(tables, { configid: id, egg_affix: [] }, undefined, { baseEnabled: true })
            data.validated.add(id)
        } catch (error) {
            diagnose(spawner.id, spawner.resourceId, error.message)
            throw error // Reject the whole pool; do not trim candidates and reweight.
        }
    }
    return { basis, candidates: [...pool].sort((a, b) => a - b) }
}
export function wildEggReward(tables, spawner, randomInt) {
    const pool = wildEggCandidatePool(tables, spawner),
        index = pool.candidates.length === 1 ? 0 : randomInt(pool.candidates.length)
    ensure(uint(index) && index < pool.candidates.length, 'Invalid wild egg random result', ErrorCode.GameConfig)
    return { ...pool, item: { itemtype: 14, itemid: pool.candidates[index], itemnum: policy.quantity } }
}
function ledger(state) {
    const saved = state.wildEggAcquisition
    if (saved === undefined) return { version: 1, count: 0, last_guid: 0, receipts: [] }
    ensure(
        saved &&
            saved.version === 1 &&
            uint(saved.count) &&
            uint(saved.last_guid) &&
            Array.isArray(saved.receipts) &&
            saved.receipts.length === Math.min(saved.count, 128) &&
            (saved.count === 0) === (saved.last_guid === 0) &&
            saved.receipts.every(
                (row, i) =>
                    row &&
                    positive(row.egg_guid) &&
                    positive(row.egg_id) &&
                    positive(row.map_id) &&
                    positive(row.obj_id) &&
                    positive(row.spawner_id) &&
                    ['direct-worldItemId', 'full-prefab-path'].includes(row.basis) &&
                    row.egg_guid <= saved.last_guid &&
                    (!i || row.egg_guid > saved.receipts[i - 1].egg_guid),
            ),
        'Malformed wild egg acquisition ledger',
        ErrorCode.GameConfig,
    )
    return saved
}
export function recordWildEggAward(state, receipt) {
    const current = ledger(state),
        egg = state.petEggs?.find((row) => row.guid === receipt.egg_guid && row.configid === receipt.egg_id)
    ensure(
        egg && positive(receipt.map_id) && positive(receipt.obj_id),
        'Wild egg award has no delivered egg',
        ErrorCode.GameConfig,
    )
    const duplicate = current.receipts.find((row) => row.egg_guid === receipt.egg_guid)
    if (duplicate) {
        ensure(
            ['map_id', 'obj_id', 'spawner_id', 'egg_id', 'egg_guid', 'basis'].every(
                (key) => duplicate[key] === receipt[key],
            ),
            'Wild egg receipt identity mismatch',
            ErrorCode.GameConfig,
        )
        return false
    }
    ensure(
        receipt.egg_guid > current.last_guid && uint(current.count + 1),
        'Wild egg acquisition order or count is invalid',
        ErrorCode.GameConfig,
    )
    markAchievementSource(state, 'wild-eggs')
    state.wildEggAcquisition = {
        version: 1,
        count: current.count + 1,
        last_guid: receipt.egg_guid,
        receipts: [...current.receipts, structuredClone(receipt)].slice(-128),
    }
    return true
}
export function wildEggProgressRule(tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 4 &&
        tokens[0] === 13008 &&
        tokens[1] === 0 &&
        tokens[2] === 0 &&
        positive(tokens[3])
    )
}
export function wildEggProgressValue(state, tokens) {
    return wildEggProgressRule(tokens) ? ledger(state).count : null
}
export function wildEggProgressRevision(state) {
    return ledger(state).count
}
