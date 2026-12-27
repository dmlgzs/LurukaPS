import policy from '../configs/home-totem-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { petView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { ensure } from './handlers/common.js'

const caches = new WeakMap(),
    sums = new WeakMap(),
    uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    valid = (condition, text) => ensure(condition, text, ErrorCode.GameConfig)
valid(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.userApproved === true &&
        policy.officiallyVerified === false &&
        policy.stacking === 'highest-level-per-building-id' &&
        policy.instances === 'placed-ready-and-stored-ready' &&
        policy.uninstantiatedInventory === false &&
        policy.recipients === 'owned-permanent-heroes-and-pets' &&
        policy.trialRecipients === false &&
        policy.heroToPetInheritance === 'keep-existing-pipeline' &&
        policy.existingInstanceSnapshots === 'do-not-rewrite',
    'Invalid local home totem policy',
)

function catalogue(tables) {
    if (caches.has(tables)) return caches.get(tables)
    const result = new Map(),
        ids = new Set(),
        attributes = new Set(tables.get('battle_info').map((row) => row.attrVal))
    for (const row of tables.get('home_totem')) {
        valid(
            uint(row.id) &&
                row.id > 0 &&
                !ids.has(row.id) &&
                uint(row.build_id) &&
                row.build_id > 0 &&
                uint(row.lv) &&
                row.lv > 0 &&
                typeof row.material === 'string' &&
                typeof row.battle_info === 'string',
            'Malformed home totem configuration',
        )
        ids.add(row.id)
        const building = tables.find('home_building', row.build_id),
            group = building && tables.get('home_building_group').find((entry) => entry.groupId === building.groupId)
        valid(
            group?.type === 65 && tables.find('home_object', row.objId),
            'Home totem building or model is unavailable',
        )
        ensure(
            !row.buff_Id && !row.buff_val,
            'Non-numerical home totem effects are not implemented',
            ErrorCode.FunctionClosed,
        )
        const attrs = new Map()
        for (const token of row.battle_info.split('|').filter(Boolean)) {
            const tuple = token.split('#').map(Number),
                [id, value] = tuple
            valid(
                tuple.length === 2 && attributes.has(id) && !attrs.has(id) && Number.isSafeInteger(value) && value >= 0,
                'Malformed home totem attribute',
            )
            attrs.set(id, value)
        }
        if (!result.has(row.build_id)) result.set(row.build_id, new Map())
        const levels = result.get(row.build_id)
        valid(!levels.has(row.lv), 'Ambiguous home totem level')
        levels.set(row.lv, { ...row, attrs })
    }
    for (const levels of result.values())
        valid(
            [...levels.keys()].sort((a, b) => a - b).every((level, index) => level === index + 1),
            'Home totem levels are not contiguous',
        )
    caches.set(tables, result)
    return result
}
export function homeTotemLevel(tables, build) {
    const levels = catalogue(tables).get(build.build_id)
    ensure(levels, 'Building is not a current home totem', ErrorCode.BuildTypeNotMatch)
    const level = build.build_level ?? 0
    valid(uint(level), 'Saved home totem level is malformed')
    // Current UI clamps legacy/missing0 to1, without changing build_id.
    const current = levels.get(Math.max(1, level))
    ensure(current, 'Saved home totem level is outside the current definition', ErrorCode.FunctionClosed)
    return { current, next: levels.get(current.lv + 1) }
}
export function homeTotemAttributes(tables, state) {
    const home = readDraftBranch(state, 'home')
    if (!home) return new Map()
    const cached = sums.get(home),
        revision = state.homeRevision ?? 0
    if (cached?.tables === tables && cached.revision === revision) return new Map(cached.attrs)
    const selected = new Map(),
        seen = new Set(),
        placed = readDraftField(home, 'builds') ?? [],
        stored = readDraftField(home, 'storedBuilds') ?? []
    valid(Array.isArray(placed) && Array.isArray(stored), 'Saved home totem instance lists are malformed')
    for (const build of [...placed, ...stored]) {
        valid(build && typeof build === 'object' && !Array.isArray(build), 'Saved home building is malformed')
        if (!catalogue(tables).has(build.build_id) && build.build_type !== 65) continue
        valid(uint(build.guid) && build.guid > 0 && !seen.has(build.guid), 'Saved home totem identity is ambiguous')
        seen.add(build.guid)
        if (build.status !== 1 || (placed.includes(build) && !build.locate)) continue
        const { current } = homeTotemLevel(tables, build)
        if ((selected.get(build.build_id)?.lv ?? 0) < current.lv) selected.set(build.build_id, current)
    }
    const attrs = new Map()
    for (const row of selected.values())
        for (const [id, value] of row.attrs) attrs.set(id, (attrs.get(id) ?? 0) + value)
    sums.set(home, { tables, revision, attrs })
    return new Map(attrs)
}
export function isHomeTotemRecipient(state, actor, kind, slot) {
    if (actor.trial || actor.trail || actor.is_trial || actor.abyss || actor.type === 2) return false
    const owned =
        kind === 'hero' ? readDraftField(readDraftBranch(state.player, 'heros_info'), 'heros') : petView(state)
    // Full roster sync already knows this position. A reordered list or
    // detached actor still needs the ordinary ownership check.
    if (Number.isInteger(slot) && slot >= 0 && slot < owned.length && owned[slot] === actor) return true
    return !!findActor(owned, actor.guid)
}
export function actorTotemAttributes(tables, state, actor, kind, slot) {
    if (!isHomeTotemRecipient(state, actor, kind, slot)) return new Map()
    const attrs = homeTotemAttributes(tables, state)
    return attrs
}
