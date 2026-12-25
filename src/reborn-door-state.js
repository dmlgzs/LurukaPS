import policyDefault from '../configs/reborn-door-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { rebornDoorCatalogue } from './reborn-door-catalogue.js'
import { readDraftField } from './dirty-rows.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    object = (value) => !!value && typeof value === 'object' && !Array.isArray(value)

export function rebornDoorLocalCycle(now, hour) {
    ensure(
        uint(now) && Number.isInteger(hour) && hour >= 0 && hour <= 23,
        'Invalid local reborn door clock',
        ErrorCode.GameConfig,
    )
    const start = new Date(now * 1000)
    start.setHours(hour, 0, 0, 0)
    if (start.getTime() > now * 1000) start.setDate(start.getDate() - 1)
    const next = new Date(start)
    next.setDate(next.getDate() + 1)
    const from = start.getTime() / 1000,
        until = next.getTime() / 1000
    ensure(uint(from) && uint(until) && until > now, 'Local reborn door boundary overflow', ErrorCode.GameConfig)
    return { key: String(from), from, until }
}

const sealed = (value) =>
    value === null || typeof value !== 'object' || (Object.isFrozen(value) && Object.values(value).every(sealed))

// Policy-controlled state machine. Wire projection and accepted-death hooks
// remain separate; these methods never publish packets or grant rewards.
export function createRebornDoorState(tables, policy = policyDefault, { candidate = false } = {}) {
    const enabled = policy.enabled === true
    if (enabled)
        ensure(
            policy.version === 1 &&
                policy.origin === 'LOCAL' &&
                (candidate || (policy.reviewOnly === false && policy.humanApproved === true)) &&
                policy.calendar === 'server-local' &&
                policy.portalSelection === 'uniform-without-replacement' &&
                policy.enemySelection === 'tuple-first-relative-weight-fixed-per-door-cycle' &&
                policy.worldLevelSnapshot === 'cycle-creation' &&
                policy.abandon === 'retry-fixed-selection-with-new-instance' &&
                policy.victory === 'accepted-owned-final-death' &&
                policy.killRewards === 'current-pack-material-drops-on-accepted-owned-death' &&
                policy.levelRewards === 'client-upper-bounds-local-account-capped' &&
                policy.capture === 'accepted-capture-with-level-currency-without-kill-materials' &&
                policy.history === 'no-backfill',
            'Reborn door policy is not enabled for this runtime',
            ErrorCode.FunctionClosed,
        )
    const model = () => rebornDoorCatalogue(tables)
    // A committed ledger is sealed, so one validation holds until it is replaced.
    const validated = new WeakMap()
    function saved(state) {
        const row = readDraftField(state, 'rebornDoors')
        if (row === undefined) return null
        const owner = state.player.basic_info.id
        if (object(row) && validated.get(row) === owner) return row
        ensure(
            object(row) &&
                row.version === 1 &&
                uint(row.ownerId) &&
                row.ownerId > 0 &&
                row.ownerId === state.player.basic_info.id &&
                object(row.cycles) &&
                Object.keys(row.cycles).length <= 2 &&
                typeof row.current === 'string' &&
                !!row.cycles[row.current] &&
                uint(row.revision) &&
                (row.settlementRevision === undefined || uint(row.settlementRevision)) &&
                (row.lootRevision === undefined || uint(row.lootRevision)) &&
                uint(row.nextObjectId),
            'Invalid reborn door state',
            ErrorCode.GameConfig,
        )
        for (const [key, cycle] of Object.entries(row.cycles)) {
            ensure(
                object(cycle) &&
                    String(cycle.from) === key &&
                    uint(cycle.from) &&
                    uint(cycle.until) &&
                    cycle.until > cycle.from &&
                    object(cycle.doors),
                'Invalid reborn door cycle',
                ErrorCode.GameConfig,
            )
            for (const [portalKey, door] of Object.entries(cycle.doors)) {
                ensure(
                    object(door) &&
                        door.portalKey === portalKey &&
                        uint(door.groupId) &&
                        uint(door.spawnerId) &&
                        door.spawnerId > 0 &&
                        Array.isArray(door.packIds) &&
                        door.packIds.length > 0 &&
                        door.packIds.length <= 24 &&
                        door.packIds.every((id) => uint(id) && id > 0) &&
                        uint(door.worldLevel) &&
                        door.worldLevel > 0 &&
                        ['available', 'entered', 'defeated', 'captured'].includes(door.status),
                    'Invalid reborn door selection',
                    ErrorCode.GameConfig,
                )
                const portal = model().portals.get(portalKey),
                    candidates = portal?.enemyPools.get(door.worldLevel)
                ensure(
                    candidates?.some(
                        (entry) =>
                            entry.groupId === door.groupId &&
                            entry.spawnerId === door.spawnerId &&
                            entry.packIds.length === door.packIds.length &&
                            entry.packIds.every((id, index) => id === door.packIds[index]),
                    ),
                    'Saved reborn door selection has no current reference',
                    ErrorCode.GameConfig,
                )
                ensure(
                    door.objectId === undefined ||
                        (uint(door.objectId) && door.objectId >= 10000000 && door.objectId <= 99999999),
                    'Invalid saved reborn dynamic identity',
                    ErrorCode.GameConfig,
                )
                const outcomes = door.outcomes ?? {},
                    validOutcomes =
                        object(outcomes) &&
                        Object.entries(outcomes).every(([id, kind]) => {
                            if (!/^[1-9]\d{0,19}$/.test(id) || !['kill', 'capture'].includes(kind)) return false
                            const uid = BigInt(id)
                            return (
                                uid >> 56n === 3n &&
                                Number(uid & 0xffffffffn) === door.objectId &&
                                Number((uid >> 32n) & 0xffffffn) < door.packIds.length
                            )
                        }),
                    terminal = ['defeated', 'captured'].includes(door.status)
                ensure(
                    validOutcomes &&
                        (!terminal ||
                            (uint(door.settledAt) &&
                                Object.keys(outcomes).length === door.packIds.length &&
                                (door.status === 'captured') ===
                                    Object.values(outcomes).every((kind) => kind === 'capture'))),
                    'Invalid saved reborn settlement',
                    ErrorCode.GameConfig,
                )
                const receipts = door.killRewards ?? {}
                ensure(
                    object(receipts) &&
                        Object.entries(receipts).every(
                            ([id, receipt]) => outcomes[id] === 'kill' && validOutcomeRewardReceipt(door, id, receipt),
                        ),
                    'Invalid saved reborn kill rewards',
                    ErrorCode.GameConfig,
                )
                const catches = door.captureRewards ?? {}
                ensure(
                    object(catches) &&
                        Object.entries(catches).every(
                            ([id, receipt]) =>
                                outcomes[id] === 'capture' &&
                                validOutcomeRewardReceipt(door, id, receipt) &&
                                receipt.dropIds.length === 0 &&
                                receipt.rewards.length === 0,
                        ),
                    'Invalid saved reborn catch rewards',
                    ErrorCode.GameConfig,
                )
            }
        }
        if (row.active)
            ensure(
                object(row.active) &&
                    row.cycles[row.active.cycle]?.doors[row.active.portalKey]?.objectId === row.active.objectId &&
                    uint(row.active.objectId) &&
                    row.active.objectId >= 10000000 &&
                    ['entered', 'defeated', 'captured'].includes(
                        row.cycles[row.active.cycle].doors[row.active.portalKey].status,
                    ),
                'Reborn door active instance is missing',
                ErrorCode.GameConfig,
            )
        if (sealed(row)) validated.set(row, owner)
        return row
    }
    function draft(state) {
        ensure(
            uint(state.player.basic_info.id) && state.player.basic_info.id > 0,
            'Invalid reborn door owner',
            ErrorCode.GameConfig,
        )
        const old = saved(state)
        return old
            ? structuredClone(old)
            : {
                  version: 1,
                  ownerId: state.player.basic_info.id,
                  revision: 0,
                  cycles: {},
                  active: null,
                  nextObjectId: 10000000,
              }
    }
    function install(state, row) {
        ensure(row.revision < 0xffffffff, 'Reborn door revision exhausted', ErrorCode.GameConfig)
        row.revision++
        state.rebornDoors = row
    }
    function draw(random, size) {
        const result = random(size)
        ensure(uint(result) && result < size, 'Invalid reborn door random draw', ErrorCode.GameConfig)
        return result
    }
    function prepare(state, now, worldLevel, random) {
        if (!enabled) return false
        ensure(
            typeof worldLevel === 'function' || (uint(worldLevel) && worldLevel > 0),
            'Invalid reborn door world level',
            ErrorCode.GameConfig,
        )
        const levels = new Map(),
            levelOf = (portal) => {
                if (!levels.has(portal.key)) {
                    const level = typeof worldLevel === 'function' ? worldLevel(portal) : worldLevel
                    ensure(uint(level) && level > 0, 'Invalid reborn source-map difficulty', ErrorCode.GameConfig)
                    levels.set(portal.key, level)
                }
                return levels.get(portal.key)
            }
        const boundary = rebornDoorLocalCycle(now, policy.resetHour),
            current = saved(state)
        if (current?.cycles[boundary.key]) return false
        const row = draft(state),
            doors = {}
        for (const { row: group, portals } of model().groups.values()) {
            const pool = portals.filter((portal) => portal.difficulties.has(levelOf(portal)))
            ensure(
                pool.length >= group.rebornQuantity,
                'Reborn door difficulty has too few configured portals',
                ErrorCode.GameConfig,
            )
            for (let count = 0; count < group.rebornQuantity; count++) {
                const [portal] = pool.splice(draw(random, pool.length), 1),
                    selectedLevel = levelOf(portal),
                    candidates = portal.enemyPools.get(selectedLevel)
                ensure(candidates?.length, 'Reborn door difficulty is not configured', ErrorCode.GameConfig)
                const total = candidates.reduce((sum, item) => sum + item.weight, 0)
                ensure(uint(total) && total > 0, 'Invalid reborn enemy pool total', ErrorCode.GameConfig)
                let roll = draw(random, total)
                const selected = candidates.find((item) => {
                    roll -= item.weight
                    return roll < 0
                })
                doors[portal.key] = {
                    portalKey: portal.key,
                    worldLevel: selectedLevel,
                    groupId: selected.groupId,
                    spawnerId: selected.spawnerId,
                    packIds: [...selected.packIds],
                    status: 'available',
                }
            }
        }
        row.cycles[boundary.key] = { ...boundary, doors }
        row.current = boundary.key
        for (const key of Object.keys(row.cycles))
            if (key !== row.current && key !== row.active?.cycle) delete row.cycles[key]
        install(state, row)
        return true
    }
    function active(state) {
        if (!enabled) return null
        const row = saved(state)
        return row?.active
            ? {
                  identity: row.active,
                  door: row.cycles[row.active.cycle].doors[row.active.portalKey],
                  portal: model().portals.get(row.active.portalKey),
              }
            : null
    }
    function admitEntry(state, pointId, now) {
        if (!enabled) return null
        const portal = model().entryPoints.get(pointId)
        if (!portal) return null
        const row = saved(state),
            boundary = rebornDoorLocalCycle(now, policy.resetHour),
            door = row?.cycles[boundary.key]?.doors[portal.key]
        ensure(
            state.world.map_id === portal.row.cityId && !row?.active && door?.status === 'available',
            'Reborn door is not active',
            ErrorCode.PointInvalid,
        )
        return { cycle: boundary.key, portalKey: portal.key, portal, door }
    }
    function enter(state, admission, now) {
        ensure(enabled && uint(now), 'Reborn door runtime is unavailable', ErrorCode.FunctionClosed)
        const fresh = admitEntry(state, admission.portal.entry.id, now)
        ensure(
            fresh?.cycle === admission.cycle && fresh.portalKey === admission.portalKey,
            'Reborn door admission changed',
            ErrorCode.PointInvalid,
        )
        const row = draft(state),
            door = row.cycles[fresh.cycle].doors[fresh.portalKey]
        ensure(row.nextObjectId < 99999999, 'Reborn door dynamic identity exhausted', ErrorCode.GameConfig)
        const map = fresh.portal.entry.cityId
        let attempts = 0
        while (state.worldObjects?.[`${map}:${row.nextObjectId}`]) {
            ensure(
                ++attempts <= 1024 && row.nextObjectId < 99999998,
                'Reborn door dynamic identity work limit',
                ErrorCode.GameConfig,
            )
            row.nextObjectId++
        }
        const objectId = row.nextObjectId++
        Object.assign(door, { status: 'entered', objectId, enteredAt: now })
        delete door.outcomes
        delete door.settledAt
        delete door.killRewards
        delete door.captureRewards
        row.active = { cycle: fresh.cycle, portalKey: fresh.portalKey, objectId }
        install(state, row)
        return active(state)
    }
    function leave(state) {
        if (!enabled || !saved(state)?.active) return false
        const row = draft(state),
            door = row.cycles[row.active.cycle].doors[row.active.portalKey]
        // This is proposed candidate behavior, not an approved official rule:
        // an uncompleted entry retains its selected group for a future retry.
        if (door.status === 'entered') door.status = 'available'
        row.active = null
        for (const key of Object.keys(row.cycles)) if (key !== row.current) delete row.cycles[key]
        install(state, row)
        return true
    }
    function acceptOutcomes(state, proofs, now) {
        const current = active(state)
        if (!current || current.door.status !== 'entered' || !proofs.length) return false
        ensure(uint(now), 'Invalid reborn settlement time', ErrorCode.GameConfig)
        const row = draft(state),
            door = row.cycles[current.identity.cycle].doors[current.identity.portalKey],
            outcomes = { ...door.outcomes }
        let changed = false
        for (const proof of proofs) {
            const uid = BigInt(proof.uid),
                slot = Number((uid >> 32n) & 0xffffffn)
            ensure(
                uid >> 56n === 3n &&
                    Number(uid & 0xffffffffn) === current.identity.objectId &&
                    slot < door.packIds.length &&
                    ['kill', 'capture'].includes(proof.kind),
                'Invalid reborn outcome identity',
                ErrorCode.GameConfig,
            )
            if (!outcomes[String(uid)]) {
                outcomes[String(uid)] = proof.kind
                changed = true
            }
        }
        if (!changed) return false
        door.outcomes = outcomes
        const complete = door.packIds.every(
            (_, slot) => outcomes[((3n << 56n) | (BigInt(slot) << 32n) | BigInt(door.objectId)).toString()],
        )
        if (complete) {
            door.status = Object.values(outcomes).every((kind) => kind === 'capture') ? 'captured' : 'defeated'
            door.settledAt = now
            ensure(
                uint(row.settlementRevision ?? 0) && (row.settlementRevision ?? 0) < 0xffffffff,
                'Reborn settlement revision exhausted',
                ErrorCode.GameConfig,
            )
            row.settlementRevision = (row.settlementRevision ?? 0) + 1
        }
        install(state, row)
        return complete
    }
    function validOutcomeRewardReceipt(door, uid, receipt) {
        const slot = Number((BigInt(uid) >> 32n) & 0xffffffn)
        return (
            object(receipt) &&
            receipt.uid === uid &&
            receipt.packId === door.packIds[slot] &&
            uint(receipt.generation) &&
            receipt.generation > 0 &&
            uint(receipt.time) &&
            Array.isArray(receipt.dropIds) &&
            receipt.dropIds.length <= 64 &&
            receipt.dropIds.every((id) => uint(id) && id > 0) &&
            Array.isArray(receipt.rewards) &&
            receipt.rewards.length <= 4096 &&
            validLevelReceipt(receipt.levelRewards) &&
            receipt.rewards.every(
                (item) =>
                    object(item) &&
                    item.itemtype === 3 &&
                    uint(item.itemid) &&
                    item.itemid > 0 &&
                    uint(item.itemnum) &&
                    item.itemnum > 0,
            )
        )
    }
    function validLevelReceipt(value) {
        if (value === undefined) return true // Previously settled material-only history is not backfilled.
        const items = (rows) =>
            Array.isArray(rows) &&
            rows.length <= 4096 &&
            rows.every(
                (item) =>
                    object(item) &&
                    item.itemtype === 10 &&
                    uint(item.itemid) &&
                    item.itemid > 0 &&
                    uint(item.itemnum) &&
                    item.itemnum > 0,
            ) &&
            new Set(rows.map((item) => item.itemid)).size === rows.length
        return (
            object(value) &&
            uint(value.level) &&
            value.level > 0 &&
            uint(value.index) &&
            uint(value.upperBound) &&
            value.upperBound >= value.level &&
            /^27#\d+#\d+$/.test(value.token) &&
            items(value.requested) &&
            items(value.granted) &&
            value.granted.every(
                (item) => item.itemnum <= (value.requested.find((row) => row.itemid === item.itemid)?.itemnum ?? 0),
            )
        )
    }
    function recordRewards(state, receipts, kind) {
        if (!receipts.length) return
        const current = active(state)
        ensure(current, 'Reborn reward instance is missing', ErrorCode.GameConfig)
        const row = draft(state),
            door = row.cycles[current.identity.cycle].doors[current.identity.portalKey]
        const field = kind === 'kill' ? 'killRewards' : 'captureRewards'
        door[field] = { ...door[field] }
        for (const receipt of receipts) {
            ensure(
                door.outcomes?.[receipt.uid] === kind &&
                    !door[field][receipt.uid] &&
                    validOutcomeRewardReceipt(door, receipt.uid, receipt) &&
                    (kind === 'capture'
                        ? receipt.dropIds.length === 0 && receipt.rewards.length === 0
                        : receipt.dropIds.join('|') === tables.find('enemy_pack', receipt.packId)?.dropId) &&
                    (!receipt.levelRewards ||
                        receipt.levelRewards.token ===
                            String(tables.find('enemy_pack', receipt.packId)?.levelStepDrop).split('|')[
                                receipt.levelRewards.index
                            ]),
                'Reborn reward receipt mismatch',
                ErrorCode.GameConfig,
            )
            door[field][receipt.uid] = receipt
        }
        ensure((row.lootRevision ?? 0) < 0xffffffff, 'Reborn loot revision exhausted', ErrorCode.GameConfig)
        row.lootRevision = (row.lootRevision ?? 0) + 1
        install(state, row)
    }
    const recordKillRewards = (state, receipts) => recordRewards(state, receipts, 'kill'),
        recordCaptureRewards = (state, receipts) => recordRewards(state, receipts, 'capture')
    return {
        enabled,
        model,
        prepare,
        active,
        admitEntry,
        enter,
        leave,
        acceptOutcomes,
        recordKillRewards,
        recordCaptureRewards,
    }
}
