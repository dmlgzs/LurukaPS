import policy from '../configs/world-enemy-rewards-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { WorldObjectCatalog } from './world-objects.js'
import { worldView } from './world-object-draft.js'
import { enemyDefinition } from './enemy-state.js'
import { combatEnemyRoot, combatEntityView } from './combat-enemy-lifecycle.js'
import { captureSpawnScope, currentCaptureResult, sameCaptureSpawnScope } from './pet-capture-scope.js'
import { grantWorldEnemyLoot } from './reborn-door-rewards.js'
import { grantBattleProgress } from './battle-actor-progress.js'
import { petFavorConstant } from './pet-favor.js'
import { grantRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'

const catalogs = new WeakMap()
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
ensure(
    policy.version === 2 &&
        policy.origin === 'LOCAL' &&
        policy.source === 'single-player-permanent-world-static-normal-groups' &&
        policy.material === 'enemy_pack.dropId-on-kill-or-catch' &&
        policy.capture === 'same-world-loot-as-kill' &&
        policy.progress === 'active-permanent-formation-each' &&
        policy.heroFightFavor === 'per-hero-daily-HERO_FAVORABILITY_MAX' &&
        policy.levelModel === 'reuse-existing-LOCAL-ENEMY_LEVEL_STEP-upper-bounds',
    'Ordinary world reward policy is malformed',
    ErrorCode.GameConfig,
)

function source(c, id) {
    const state = c.state,
        battle = state.combat
    if (
        state.sharedTeamRun ||
        battle?.map_id !== state.world.map_id ||
        c.tables.find('world_city', state.world.map_id)?.type !== 1 ||
        !/^[1-9]\d*$/.test(id) ||
        BigInt(id) >> 56n !== 3n
    )
        return null
    const objectId = Number(BigInt(id) & 0xffffffffn),
        slot = Number((BigInt(id) >> 32n) & 0xffffffn),
        root = combatEnemyRoot(id),
        activation = battle.enemyActivations?.[root]
    if (
        !activation?.active ||
        typeof activation.scopeKey !== 'string' ||
        !Array.isArray(activation.packIds) ||
        activation.scopeKey.startsWith('reborn:')
    )
        return null
    const record = worldView(state)?.[`${state.world.map_id}:${objectId}`]
    if (record?.expand_data?.dynamic_obj) return null
    let catalog = catalogs.get(c.tables)
    if (!catalog) catalogs.set(c.tables, (catalog = new WorldObjectCatalog(c.tables)))
    const row = catalog.find('worldmap_' + state.world.map_id, objectId),
        spawner = row && c.tables.find('world_spawner', row.spawnerId)
    if (![50, 51].includes(spawner?.objectType)) return null
    const definition = enemyDefinition(c.tables, state, id),
        pack = definition && c.tables.find('enemy_pack', definition.pack_id)
    if (
        !definition ||
        definition.npc_duel ||
        !pack ||
        pack.ECampType === 2 ||
        pack.specialCreateType === 1 ||
        (!pack.dropId && !pack.levelStepDrop) ||
        activation.packIds[slot] !== definition.pack_id
    )
        return null
    return { root, slot, activation, actor: { ...definition, uuid: id }, battle, catalog }
}

// Each 10729 has its own nominal reward. Individual balances and level-ups
// are calculated once for the entire accepted report, never as wallet IDs.
const personal = new Map([
    [4, 'heroFavor'],
    [5, 'petFavor'],
    [11, 'heroExp'],
    [14, 'petExp'],
])
function worldRewards(c, value, progress) {
    const { actor, catalog, activation } = value
    const receipt = grantWorldEnemyLoot(c, actor.uuid, actor, activation.generation)
    const type = c.tables.find('enemy', actor.config_id)?.enemyType
    const rows = c.tables
        .get('world_difficulty_drop')
        .filter((row) => row.monsterType === type && row.lowLevel <= actor.level && actor.level <= row.topLevel)
    ensure(rows.length <= 1, 'Overlapping world enemy reward bands', ErrorCode.GameConfig)
    const bonus = []
    const amount = petFavorConstant(c.tables, 'BATTLE_DROP_PET_FAVORABILITY')
    if (amount) bonus.push({ itemtype: 10, itemid: 5, itemnum: amount })
    if (rows.length) {
        const drops = catalog.drops(rows[0].drop, c.randomInt)
        const wallet = []
        for (const item of drops) {
            ensure(
                item.itemtype === 3 || (item.itemtype === 10 && (item.itemid === 2 || personal.has(item.itemid))),
                'Unsupported world enemy level reward',
                ErrorCode.FunctionClosed,
            )
            if (item.itemtype === 3 || item.itemid === 2) wallet.push(item)
            bonus.push(item)
        }
        if (wallet.length) grantRewards(c.tables, c.state, wallet)
        receipt.difficultyDrop = rows[0].drop
    }
    for (const item of bonus) {
        const key = item.itemtype === 10 && personal.get(item.itemid)
        if (key) progress[key] = (progress[key] ?? 0) + item.itemnum
    }
    receipt.rewards = [...bonus, ...receipt.rewards]
    return receipt
}
function displayItem(item) {
    const row = item.itemtype === 10 ? { ...item, sort_arg1: 2 } : item
    return { ...row, display_items: [row] }
}
function rewardPacket(tables, receipt) {
    const src = rewardSource(tables, 'worldEnemyKill')
    const particles = receipt.levelRewards?.granted
    return {
        obj_id: receipt.uid,
        reason: receipt.kind === 'capture' ? 1 : 0,
        rewards: { src, rewards: receipt.rewards.map(displayItem) },
        ...(particles?.length ? { element_rewards: { src, rewards: particles.map(displayItem) } } : {}),
    }
}
// Only the first successful 11224 may display the committed roll. This path
// cannot roll, grant, or change a balance, even after an encode retry.
export function presentWorldEnemyCapture(c, id) {
    const caught = currentCaptureResult(c.state, id)
    if (!caught || !sameCaptureSpawnScope(caught.capture_scope, captureSpawnScope(c.state, id))) return
    const activation = c.state.combat.enemyActivations?.[combatEnemyRoot(id)]
    const slot = Number((BigInt(id) >> 32n) & 0xffffffn)
    const receipt = activation?.world_rewards?.[slot]
    if (
        activation?.active &&
        receipt?.kind === 'capture' &&
        receipt.uid === id &&
        receipt.capture_guid === caught.guid &&
        receipt.generation === activation.generation &&
        receipt.scope_key === activation.scopeKey &&
        receipt.packId === activation.packIds[slot]
    )
        c.pushBefore('CSProtoFightReward', rewardPacket(c.tables, receipt))
}
function settled(value, outcome) {
    const previous = value.activation.world_rewards?.[value.slot]
    if (!previous) return false
    ensure(
        object(previous) &&
            ['kill', 'capture'].includes(previous.kind) &&
            Number.isSafeInteger(previous.generation) &&
            previous.generation > 0 &&
            typeof previous.scope_key === 'string' &&
            Array.isArray(previous.rewards),
        'Ordinary world reward receipt is malformed',
        ErrorCode.GameConfig,
    )
    if (previous.generation !== value.activation.generation || previous.scope_key !== value.activation.scopeKey)
        return false
    ensure(
        previous.packId === value.actor.pack_id,
        'Ordinary world receipt pack does not match its actor',
        ErrorCode.GameConfig,
    )
    ensure(
        previous.kind === outcome,
        'This actor life already has another settled outcome',
        outcome === 'capture' ? ErrorCode.CannotCatch : ErrorCode.InvalidTarget,
    )
    return true
}
function accept(c, id, value, kind, progress) {
    ensure(
        value.activation.world_rewards === undefined || object(value.activation.world_rewards),
        'Ordinary world reward slot ledger is malformed',
        ErrorCode.GameConfig,
    )
    if (settled(value, kind)) return false
    const receipt = worldRewards(c, value, progress)
    receipt.kind = kind
    receipt.scope_key = value.activation.scopeKey
    if (kind === 'capture') receipt.capture_guid = currentCaptureResult(c.state, id).guid
    const revision = value.battle.worldRewardRevision ?? 0
    ensure(
        Number.isSafeInteger(revision) && revision >= 0 && revision < 0xffffffff,
        'Ordinary world reward revision is exhausted',
        ErrorCode.GameConfig,
    )
    value.battle.enemyActivations = {
        ...value.battle.enemyActivations,
        [value.root]: {
            ...value.activation,
            world_rewards: {
                ...value.activation.world_rewards,
                [value.slot]: receipt,
            },
        },
    }
    value.battle.worldRewardRevision = revision + 1
    if (kind === 'kill') c.push('CSProtoFightReward', rewardPacket(c.tables, receipt))
    return true
}
export function settleWorldEnemyKills(c, ownedDeaths) {
    if (!ownedDeaths?.size) return false
    const progress = {}
    let changed = false
    for (const id of ownedDeaths) {
        const value = source(c, String(id)),
            terminal = c.state.combat?.enemyTerminals?.[id],
            actor = combatEntityView(c.state.combat, id)
        if (
            !value ||
            !actor ||
            actor.hp !== 0 ||
            actor.alive_state !== 1 ||
            actor.captured ||
            actor.pack_id !== value.actor.pack_id ||
            terminal?.generation !== value.activation.generation
        )
            continue
        changed = accept(c, String(id), value, 'kill', progress) || changed
    }
    if (changed) grantBattleProgress(c, progress)
    return changed
}
export function settleWorldEnemyCapture(c, id) {
    const value = source(c, String(id))
    if (!value || !currentCaptureResult(c.state, String(id))) return false
    const progress = {}
    if (!accept(c, String(id), value, 'capture', progress)) return false
    grantBattleProgress(c, progress)
    return true
}
