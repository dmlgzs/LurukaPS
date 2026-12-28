import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'
import { isPlayerDamageSource } from './damage-owner.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const guid = (value) =>
    typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 0xffffffffffffffffn

function previous(state) {
    const value = state.worldBossDeathFacts
    if (value === undefined) return { version: 1, revision: 0, entries: [] }
    ensure(
        value &&
            value.version === 1 &&
            Number.isSafeInteger(value.revision) &&
            value.revision >= 0 &&
            Array.isArray(value.entries) &&
            value.entries.length <= 128 &&
            value.entries.every(
                (row) =>
                    row &&
                    Number.isSafeInteger(row.sequence) &&
                    row.sequence > 0 &&
                    row.sequence <= value.revision &&
                    positive(row.map_id) &&
                    positive(row.object_id) &&
                    positive(row.enemy_id) &&
                    positive(row.enemy_pack_id) &&
                    guid(row.actor_guid) &&
                    Number.isSafeInteger(row.time) &&
                    row.time > 0 &&
                    positive(row.runtime_epoch),
            ),
        'Limited boss death facts are damaged',
        ErrorCode.GameConfig,
    )
    return value
}

// Only the accepted alive->dead hook calls this producer. These are bounded
// source facts, not daily quota, spawn counts or a reconstruction of old kills.
export function recordWorldBossDeathFact(tables, state, entity, now) {
    if (
        !entity ||
        entity.hp !== 0 ||
        entity.alive_state !== 1 ||
        entity.captured ||
        entity.npc_duel ||
        state.sharedTeamRun ||
        state.combat?.map_id !== state.world.map_id ||
        tables.find('world_city', state.world.map_id)?.type !== 1 ||
        !guid(entity.uuid)
    )
        return null
    const id = BigInt(entity.uuid),
        pack = tables.find('enemy_pack', entity.pack_id)
    // The exported column starts with a capital letter; the current C# getter
    // lowercases it. Do not infer quota from ordinary boss achievement counts.
    if (
        id >> 56n !== 3n ||
        pack?.RefreshLimitType !== 1 ||
        pack.enemyId !== entity.config_id ||
        pack.ECampType === 2 ||
        pack.specialCreateType === 1
    )
        return null
    const objectId = Number(id & 0xffffffffn),
        battle = state.combat,
        activation = battle.enemyActivations?.[combatEnemyRoot(entity.uuid)]
    ensure(
        positive(objectId) &&
            entity.object_id === objectId &&
            positive(battle.runtimeEpoch) &&
            Number.isSafeInteger(now) &&
            now > 0,
        'Limited boss death source is damaged',
        ErrorCode.GameConfig,
    )
    const old = previous(state)
    ensure(old.revision < Number.MAX_SAFE_INTEGER, 'Boss death fact sequence exhausted', ErrorCode.GameConfig)
    const fact = {
        sequence: old.revision + 1,
        map_id: state.world.map_id,
        object_id: objectId,
        enemy_id: entity.config_id,
        enemy_pack_id: entity.pack_id,
        actor_guid: entity.uuid,
        time: now,
        runtime_epoch: battle.runtimeEpoch,
        ...(activation?.packIds?.[Number((id >> 32n) & 0xffffffn)] === entity.pack_id && positive(activation.generation)
            ? { generation: activation.generation, scope_key: activation.scopeKey, source_kind: activation.sourceKind }
            : {}),
        ...(guid(entity.final_blow_guid)
            ? {
                  attacker_guid: entity.final_blow_guid,
                  player_source: isPlayerDamageSource(state, entity.final_blow_guid),
              }
            : {}),
    }
    // Replace the whole branch: BattleInfoReduce uses a shallow transaction
    // draft, so mutating an existing entries array would leak through rollback.
    state.worldBossDeathFacts = { version: 1, revision: fact.sequence, entries: [...old.entries.slice(-127), fact] }
    return fact
}
