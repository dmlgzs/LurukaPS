import { ErrorCode } from '../error-codes.js'
import { ensure, hero, pet } from './common.js'
import { optionalRows } from './table-optional.js'
import { u64 } from '../combat-state.js'

// RogueLike requests (10610-10649) and RogueBoxGet (9975).
//
// Evidence (client 1.0.2.2): every rogue_* table in the original export
// (AzurPromiliaData_1.0.2.2\CN\tables) and in the server copy has zero rows;
// tables_index only lists the files. The client still ships the RogueLike UI
// and the Rogue* error codes, so the feature is real but its graph, shop,
// event, reward and skill-tree data is absent from this client build.
//
// Without those rows the server cannot resolve a rogue id, a room node, a
// shop stock, an event option or a reward id. Each handler below therefore
// validates the fields the client actually sent (ownership, bounds, identity)
// and then fails with the client's own Rogue* error code. No graph data is
// invented and no handler returns a fake success. The run ledger is only
// created once rogue_activity has a matching row, so the state-only
// operations (team save, hero recover, selection reset, resume) become real
// as soon as the client data exists.
const RUN_VERSION = 1
const MAX_TEAM = 8
const MAX_REWARD_LIST = 32

function uint(value, label, max = 0xffffffff) {
    ensure(Number.isSafeInteger(value) && value >= 0 && value <= max, `Invalid ${label}`)
    return value
}
function rows(tables, name) {
    return optionalRows(tables, name)
}
function activeRun(c) {
    const run = c.state.rogueLikeRun
    ensure(run && run.version === RUN_VERSION, 'No active rogue run', ErrorCode.RogueGraphRunningNone)
    return run
}
function rogueActivity(tables, rogueId) {
    const row = rows(tables, 'rogue_activity').find((entry) => entry.id === rogueId)
    ensure(row, 'Rogue activity configuration unavailable', ErrorCode.RogueActConfNotExit)
    return row
}
function graphNode(tables, nodeUid) {
    const row = rows(tables, 'rogue_graph_node').find((entry) => entry.nodeId === nodeUid)
    ensure(row, 'Rogue node configuration unavailable', ErrorCode.RogueNodeConfNotExit)
    return row
}
function requireRows(tables, name, message, code = ErrorCode.RogueActConfNotExit) {
    const list = rows(tables, name)
    ensure(list.length > 0, message, code)
    return list
}
function wearList(c, list, label) {
    ensure(Array.isArray(list) && list.length <= MAX_TEAM, `Too many ${label}`)
    const heroes = new Set(),
        pets = new Set()
    for (const entry of list) {
        ensure(entry && typeof entry === 'object', `Invalid ${label} entry`)
        const heroGuid = u64(entry.hero_guid),
            petGuid = u64(entry.pet_guid)
        if (heroGuid !== '0') {
            ensure(!heroes.has(heroGuid), `Duplicate ${label} hero`)
            hero(c.state, heroGuid)
            heroes.add(heroGuid)
        }
        if (petGuid !== '0') {
            ensure(!pets.has(petGuid), `Duplicate ${label} pet`)
            pet(c.state, petGuid)
            pets.add(petGuid)
        }
    }
    return list.length
}

export function registerRogueLike(on) {
    on('RogueLikeCreateRogue', (c, r) => {
        const rogueId = uint(r.rogue_id, 'rogue id')
        ensure(rogueId > 0, 'Invalid rogue id')
        const control = u64(r.control)
        if (control !== '0') hero(c.state, control)
        wearList(c, r.heros ?? [], 'rogue heroes')
        ensure(typeof (r.force ?? false) === 'boolean', 'Invalid rogue force flag')
        // An existing run must be resumed or quit, never silently replaced.
        ensure(!c.state.rogueLikeRun, 'A rogue run already exists', ErrorCode.RogueGraphRunningNone)
        rogueActivity(c.tables, rogueId)
        c.state.rogueLikeRun = {
            version: RUN_VERSION,
            rogue_id: rogueId,
            control,
            heroes: (r.heros ?? []).map((entry) => ({
                hero_guid: u64(entry.hero_guid),
                pet_guid: u64(entry.pet_guid),
            })),
            node_uid: 0,
            revived: [],
            selection: [],
            created_at: c.now,
        }
    })
    on('RogueLikeEnterRoom', (c, r) => {
        const nodeUid = uint(r.node_uid, 'rogue node')
        const run = activeRun(c)
        ensure(nodeUid > 0, 'Invalid rogue node')
        graphNode(c.tables, nodeUid)
        ensure(run.node_uid !== nodeUid, 'Already in this rogue room', ErrorCode.RogueNextNotInCurrPath)
        run.node_uid = nodeUid
    })
    on('RogueLikeCarpDragonRwdSelectReq', (c, r) => {
        uint(r.id, 'carp/dragon reward')
        uint(r.type, 'carp/dragon reward type')
        const run = activeRun(c)
        requireRows(c.tables, 'rogue_carp', 'Rogue carp configuration unavailable')
        ensure(!(run.claimed ?? []).includes(`cd:${r.id}`), 'Reward already selected', ErrorCode.RogueNodeConfNotExit)
        ;(run.claimed ??= []).push(`cd:${r.id}`)
    })
    on('RogueLikeShopInfo', (c, r) => {
        uint(r.npc_id, 'rogue shop npc')
        uint(r.npc_guid, 'rogue shop npc guid')
        activeRun(c)
        requireRows(c.tables, 'rogue_carp', 'Rogue shop configuration unavailable')
    })
    on('RogueLikeShopBuy', (c, r) => {
        const ids = r.carp_ids ?? []
        ensure(
            Array.isArray(ids) && ids.length <= MAX_REWARD_LIST && ids.every((id) => Number.isInteger(id) && id > 0),
            'Invalid rogue shop selection',
        )
        ensure(new Set(ids).size === ids.length, 'Duplicate rogue shop selection')
        activeRun(c)
        const stock = requireRows(c.tables, 'rogue_carp', 'Rogue shop configuration unavailable')
        for (const id of ids)
            ensure(
                stock.some((row) => row.id === id),
                'Unknown rogue shop good',
                ErrorCode.RogueShopCarpNoConf,
            )
        return { carp_ids: ids }
    })
    on('RogueLikeEventSelectReq', (c, r) => {
        uint(r.gather_id, 'rogue gather')
        uint(r.event_id, 'rogue event')
        activeRun(c)
        requireRows(
            c.tables,
            'rogue_emergencies_origin',
            'Rogue event configuration unavailable',
            ErrorCode.RogueSelectEventNotExist,
        )
    })
    on('RogueLikeEventTriggerNextReq', (c, r) => {
        uint(r.event_id, 'rogue event')
        activeRun(c)
        requireRows(
            c.tables,
            'rogue_emergencies_effect',
            'Rogue event effect configuration unavailable',
            ErrorCode.RogueSelectEventNotExist,
        )
    })
    on('RogueLikeRewardReq', (c, r) => {
        uint(r.reward_type, 'rogue reward type')
        activeRun(c)
        requireRows(c.tables, 'rogue_reward', 'Rogue reward configuration unavailable')
    })
    on('RogueLikeRewardSingleReq', (c, r) => {
        uint(r.reward_id, 'rogue reward')
        activeRun(c)
        const rewards = requireRows(c.tables, 'rogue_reward', 'Rogue reward configuration unavailable')
        ensure(
            rewards.some((row) => row.id === r.reward_id),
            'Unknown rogue reward',
            ErrorCode.RogueGraphRunningNone,
        )
    })
    on('RogueLikeActivitySkill', (c, r) => {
        const node = uint(r.u32, 'rogue skill node')
        activeRun(c)
        const tree = requireRows(c.tables, 'rogue_skill_tree', 'Rogue skill tree configuration unavailable')
        ensure(
            tree.some((row) => row.id === node),
            'Unknown rogue skill node',
            ErrorCode.RogueActConfNotExit,
        )
        return { u32: node }
    })
    on('RogueLikeTeamSaveReq', (c, r) => {
        const control = u64(r.control)
        if (control !== '0') hero(c.state, control)
        wearList(c, r.members ?? [], 'rogue team members')
        const run = activeRun(c)
        run.team = {
            control,
            members: (r.members ?? []).map((entry) => ({
                hero_guid: u64(entry.hero_guid),
                pet_guid: u64(entry.pet_guid),
            })),
        }
    })
    on('RogueLikeRecoverHeroReq', (c, r) => {
        const guid = u64(r.hero_guid)
        hero(c.state, guid)
        const run = activeRun(c)
        ensure(!(run.revived ?? []).includes(guid), 'Hero already recovered', ErrorCode.RogueHpFreeEffectNotFound)
        ;(run.revived ??= []).push(guid)
    })
    on('RogueLikeRefreshSelection', (c, r) => {
        uint(r.type, 'rogue refresh type')
        uint(r.npc_id, 'rogue refresh npc')
        uint(r.npc_guid, 'rogue refresh npc guid')
        const run = activeRun(c)
        run.selection = []
    })
    on('RogueLikeDungeonResumeReq', (c, r) => {
        uint(r.mode, 'rogue resume mode')
        ensure(
            typeof (r.internal_key ?? '') === 'string' && (r.internal_key ?? '').length <= 128,
            'Invalid rogue resume key',
        )
        ensure(c.state.rogueLikeResume, 'No saved rogue dungeon', ErrorCode.RogueGraphRunningNone)
        ensure(!c.state.rogueLikeRun, 'A rogue run already exists', ErrorCode.RogueRestoreDataAlready)
        c.state.rogueLikeRun = c.state.rogueLikeResume
        delete c.state.rogueLikeResume
    })
    on('RogueBoxGet', (c, r) => {
        const chest = uint(r.u32, 'rogue chest')
        ensure(chest > 0, 'Invalid rogue chest')
        const run = activeRun(c)
        requireRows(c.tables, 'rogue_reward', 'Rogue chest configuration unavailable')
        ensure(!(run.claimed ?? []).includes(chest), 'Chest already claimed', ErrorCode.RogueGraphRunningNone)
        ;(run.claimed ??= []).push(chest)
    })
}
