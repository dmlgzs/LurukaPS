import policy from '../configs/world-enemy-rewards-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { WorldObjectCatalog } from './world-objects.js'
import { enemyDefinition } from './enemy-state.js'
import { combatEnemyRoot, combatEntityStates } from './combat-enemy-lifecycle.js'
import { currentCaptureResult } from './pet-capture-scope.js'
import { grantWorldEnemyKillRewards, grantWorldEnemyCaptureRewards } from './reborn-door-rewards.js'

const catalogs = new WeakMap()
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.source === 'single-player-permanent-world-static-normal-groups' &&
        policy.material === 'enemy_pack.dropId-on-accepted-owned-death' &&
        policy.capture === 'levelStepDrop-only' &&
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
    const record = state.worldObjects?.[`${state.world.map_id}:${objectId}`]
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
        activation.packIds[slot] !== definition.pack_id
    )
        return null
    return { root, slot, activation, actor: { ...definition, uuid: id }, battle }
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
function accept(c, id, value, kind) {
    ensure(
        value.activation.world_rewards === undefined || object(value.activation.world_rewards),
        'Ordinary world reward slot ledger is malformed',
        ErrorCode.GameConfig,
    )
    if (settled(value, kind)) return false
    const result = (kind === 'kill' ? grantWorldEnemyKillRewards : grantWorldEnemyCaptureRewards)(
        c,
        id,
        value.actor,
        value.activation.generation,
    )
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
                [value.slot]: {
                    ...result.receipt,
                    kind,
                    scope_key: value.activation.scopeKey,
                },
            },
        },
    }
    value.battle.worldRewardRevision = revision + 1
    if (result.packet) c.push('CSProtoFightReward', result.packet)
    return true
}
export function settleWorldEnemyKills(c, ownedDeaths) {
    if (!ownedDeaths?.size) return false
    const lives = combatEntityStates(c.state.combat)
    let changed = false
    for (const id of ownedDeaths) {
        const value = source(c, String(id)),
            terminal = c.state.combat?.enemyTerminals?.[id],
            actor = lives[id]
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
        changed = accept(c, String(id), value, 'kill') || changed
    }
    return changed
}
export function settleWorldEnemyCapture(c, id) {
    const value = source(c, String(id))
    if (!value || !currentCaptureResult(c.state, String(id))) return false
    return accept(c, String(id), value, 'capture')
}
