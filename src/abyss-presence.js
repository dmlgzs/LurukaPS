import { enemyWireHp, enemyPhaseInfo, pushEnemyBattleInfo } from './combat-hp-wire.js'
import { createHash } from 'node:crypto'
import { abyssBattlePlan } from './abyss-battle-config.js'
import { publishCombatSceneSnapshot } from './combat-scene-snapshots.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { serverBreakSnapshot } from './combat-break.js'
import { breakCombineSnapshot } from './combat-break-combine.js'

const root = (id) => ((3n << 56n) | BigInt(id)).toString()
const valid = (value, text) => ensure(value, text, ErrorCode.GameConfig)
function context(c, run) {
    const previous = run.enemy_presence,
        token = c.connectionKey ?? c.combatSessionId,
        connection = token ? createHash('sha256').update(token).digest('hex') : (previous?.connection ?? 'internal')
    if (previous !== undefined) {
        valid(
            previous &&
                typeof previous.connection === 'string' &&
                previous.groups &&
                typeof previous.groups === 'object' &&
                !Array.isArray(previous.groups),
            'Abyss enemy presentation context is malformed',
        )
        for (const [id, group] of Object.entries(previous.groups))
            valid(
                /^[1-9][0-9]*$/.test(id) &&
                    Number(id) <= 0xffffffff &&
                    group &&
                    Number.isSafeInteger(group.generation) &&
                    group.generation > 0 &&
                    typeof group.controlled === 'boolean' &&
                    (group.slots === undefined ||
                        (Array.isArray(group.slots) &&
                            new Set(group.slots).size === group.slots.length &&
                            group.slots.every(
                                (uid) =>
                                    typeof uid === 'string' &&
                                    /^[1-9][0-9]*$/.test(uid) &&
                                    BigInt(uid) <= 0xffffffffffffffffn &&
                                    BigInt(uid) >> 56n === 3n &&
                                    Number(BigInt(uid) & 0xffffffffn) === Number(id),
                            ))),
                'Abyss enemy presentation receipt is malformed',
            )
    }
    return { connection, groups: previous?.connection === connection ? previous.groups : {} }
}
function release(c, id, group) {
    // Older local drafts admitted one group-wide agent without a slot index.
    // Drain that receipt once before publishing the current per-enemy agents.
    for (const agent_uid of group.slots ?? [root(id)]) {
        if (group.controlled) c.push('SCProtoControlChangeByDelNtf', { agent_uid })
        c.push('SCProtoObjDisappearNtf', { agent_uid })
    }
}
export function clearAbyssEnemyPresence(c) {
    const run = c.state.abyssRun
    if (!run?.enemy_presence) return
    const previous = context(c, run)
    for (const [id, group] of Object.entries(previous.groups)) release(c, id, group)
    delete run.enemy_presence
}

// Current LocalMap.InitWorldMapData excludes enemy groups50/51/53 in mode16.
// IsObjectNeedCreate additionally needs ServerMap.AddCreateObject, reached by
// SceneService.OnSyncObjAppearInternal -> SyncObjectAppear. Active/HP alone
// never admits creation. SceneService.GetObjIndex derives the slot from the
// first cli_battle_data.unit_id; an empty obj_data yields -1 and the current
// EnemyGroupUnit.SetServerPresenceState rejects that unmappable group agent.
export function publishAbyssEnemyPresence(c, publishObjects) {
    const run = c.state.abyssRun
    if (!run || run.map_id !== c.state.world.map_id) return
    const presenting = ['running', 'intro'].includes(run.phase)
    if (!presenting && !run.enemy_presence) return publishObjects?.()
    const infos = []
    const previous = context(c, run),
        desired = new Map(),
        controlled = run.phase === 'running'
    if (presenting) {
        const plan = abyssBattlePlan(c.tables, run.dungeon_id),
            expected = plan.waves[run.wave_index]?.objects
        valid(
            expected?.length &&
                expected.length === run.wave_objects?.length &&
                expected.every((id) => run.wave_objects.includes(id)),
            'Abyss presentation wave differs from its admitted plan',
        )
        for (const id of expected) {
            const object = run.scene_objects?.find((value) => value.obj_id === id),
                activation = c.state.combat?.enemyActivations?.[root(id)],
                configured = object?.expand_data?.battle_group?.monsters
            valid(
                object?.active === true &&
                    !object.complete &&
                    activation?.active === true &&
                    Number.isSafeInteger(activation.generation) &&
                    activation.generation > 0 &&
                    configured?.length,
                'Abyss presentation group is not active in its current generation',
            )
            const old = previous.groups[id],
                same = old?.generation === activation.generation && Array.isArray(old.slots),
                monsters = []
            for (const monster of configured) {
                const slot = Number((BigInt(monster.uid) >> 32n) & 0xffffffn),
                    source = plan.slots.get(id)?.[slot],
                    entity = c.state.combat.entities[monster.uid]
                valid(
                    source?.uuid === monster.uid &&
                        source.pack === monster.enemy_pack &&
                        entity?.pack_id === source.pack &&
                        Number.isSafeInteger(entity.hp) &&
                        entity.hp >= 0,
                    'Abyss presentation slot differs from its current combat actor',
                )
                if (!entity.hp) continue
                const existed = same && old.slots.includes(monster.uid)
                const sp = entity.sp ?? 0
                monsters.push({ ...monster, hp: entity.hp, sp, existed })
                if (publishObjects || !existed)
                    infos.push({
                        uuid: monster.uid,
                        hp: entity.hp,
                        sp,
                        alive_state: 0,
                        ...(!existed ? { final_blow_guid: '0' } : {}),
                        reason: publishObjects ? 1 : 0,
                    })
            }
            if (!monsters.length) continue
            desired.set(String(id), { generation: activation.generation, controlled, monsters })
        }
    }
    // A scene refresh and a new agent share the same accepted vitals. Publish
    // once after 9103 clears the cache and before any 11063. Graph-ready
    // without a map update still primes newly admitted agents on its own.
    if (publishObjects) publishCombatSceneSnapshot(c, infos, publishObjects)
    else if (infos.length) pushEnemyBattleInfo(c, { infos })
    for (const [id, group] of Object.entries(previous.groups))
        if (desired.get(id)?.generation !== group.generation || !group.slots) release(c, id, group)
        else {
            // RemoveCreateObject retires one agent. RemoveControlObjID instead
            // revokes the whole group, including the survivors of a live refresh.
            const survivors = desired.get(id).monsters
            for (const agent_uid of group.slots)
                if (!survivors.some((m) => m.uid === agent_uid)) c.push('SCProtoObjDisappearNtf', { agent_uid })
        }
    const groups = {}
    for (const [id, group] of desired) {
        const old = previous.groups[id]
        for (const monster of group.monsters) {
            const { uid: agent_uid, existed } = monster
            if (!existed) {
                const view = enemyWireHp(c, agent_uid, monster.hp)
                const data = {
                    unit_id: agent_uid,
                    fobj_base_data: { hp: view.hp, sp: monster.sp },
                    mon_base_data: { enemy_pack: monster.enemy_pack, mob_cfg_id: monster.id },
                }
                if (view.phase !== undefined) data.mon_base_data.info = enemyPhaseInfo(c, agent_uid, monster.hp)
                const breakInfo = serverBreakSnapshot(c, agent_uid),
                    combineInfo = breakCombineSnapshot(c, agent_uid)
                if (breakInfo) data.mon_base_data.break_info = breakInfo
                if (combineInfo) data.mon_base_data.break_combine_attack_state = combineInfo
                c.push('SCProtoObjAppearNtf', {
                    map_id: run.map_id,
                    agent_uid,
                    agent_type: 4,
                    obj: {
                        obj_id: Number(id),
                        obj_type: 3,
                        obj_data: [
                            { obj_index: Number((BigInt(agent_uid) >> 32n) & 0xffffffn), cli_battle_data: data },
                        ],
                    },
                    lv: monster.level,
                })
            }
            if (controlled && (!existed || !old.controlled))
                c.push('SCProtoControlChangeByAddNtf', { agent_uid, cli_data: { uuid: agent_uid } })
            else if (!controlled && existed && old.controlled) c.push('SCProtoControlChangeByDelNtf', { agent_uid })
        }
        groups[id] = { generation: group.generation, controlled, slots: group.monsters.map((m) => m.uid) }
    }
    run.enemy_presence = { connection: previous.connection, groups }
}
