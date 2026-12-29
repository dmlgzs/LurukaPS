import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ErrorCode } from '../src/error-codes.js'
import { beginSceneTransition } from '../src/scene-transition.js'
import { playerTransformMode } from '../src/player-transform-vitals.js'
import { fundCurrentCombatActors } from './combat-normal-current-fixture.js'

test('10791 checks the deployed party before creating a form and skips a fallen control without rewriting the group', () => {
    const f = petModelFixture('transform-living-control')
    try {
        const edit = (fn) => f.store.transact(f.session.id, 0, fn)
        const start = () => f.call('TransformStart', { tran_id: 310095 })
        const backup = edit((s) => {
            fundCurrentCombatActors(f.tables, s)
            const mgr = s.player.group_mgrs.find((m) => m.type === 1),
                group = mgr.groups.find((r) => r.id === mgr.cur_group)
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 107002)
            assert.notEqual(hero.guid, group.control)
            group.heros = [
                { hero_id: group.control, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            Object.assign(
                s.player.heros_info.battle_infos.find((h) => h.hero_id === group.control),
                { hp: 0, alive_state: 1 },
            )
            return hero.guid
        })
        const dead = f.state()
        assert.throws(start, { code: ErrorCode.CurGroupAllDead })
        assert.deepEqual(f.state(), dead)
        edit((s) => {
            const mgr = s.player.group_mgrs.find((m) => m.type === 1)
            mgr.groups.find((r) => r.id === mgr.cur_group).heros[1].hero_id = backup
        })
        const before = f.state()
        start()
        const after = f.state()
        assert.equal(after.world.transform.owner_id, backup)
        assert.equal(
            after.world.transform.hp,
            before.player.heros_info.battle_infos.find((h) => h.hero_id === backup).hp,
        )
        assert(after.world.transform.hp > 0)
        assert.deepEqual(after.player.group_mgrs, before.player.group_mgrs)
    } finally {
        f.store.close()
    }
})

test('current500002 server-HP transform uses its native89HP template, applies indexed damage once and retires old identities', () => {
    const f = petModelFixture('player-transform-server-hp-current'),
        graph = new TaskGraphs(f.tables).get(500002),
        edit = (fn) => f.store.transact(f.session.id, 0, fn),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        start = () => f.call('TransformStart', { tran_id: 300071 })
    let guid
    const hurt = (index, delta, target = guid) =>
        f.call('BattleInfoReduce', {
            base_time: '1800000000000',
            uint64_dic: [target],
            battle_info: [
                { hurt_info: { from_id: '0', tar_id: '1', hp_change: delta, cur_hp: 999999, dmg_inc_id: index } },
            ],
        })
    try {
        edit((s) => {
            s.tasks = []
            const task = acceptTask(graph, s, 1800000000)
            task.nodes = [makeNode(graph, 6, s)]
            task.finish_nodes = [1] // explicit controller checkpoint, no full prelude replay.
        })
        const owner = f
                .state()
                .player.group_mgrs.find((r) => r.type === 1)
                .groups.find((r) => r.id === 1).control,
            ownerBefore = structuredClone(f.state().player.heros_info.battle_infos.find((r) => r.hero_id === owner)),
            controller = graph.controllers[0].__type_TaskKiboTransferDataController
        assert.equal(controller.monsterId, 300071)
        assert.equal(controller.useServerHpLogic, true)
        const task = Object.freeze({ task_id: graph.config.id, nodes: Object.freeze([Object.freeze({ node_id: 6 })]) })
        const snapshot = {
            world: { map_id: 6219 },
            tasks: Object.freeze([task]),
            taskEpochs: Object.freeze({ [graph.config.id]: 1 }),
        }
        const mode = () => playerTransformMode(f.tables, snapshot, controller.monsterId, { strict: false })
        const original = mode()
        assert(original.use_server_hp)
        assert.equal(mode(), original, 'reuse only immutable inputs')
        snapshot.taskEpochs = Object.freeze({ [graph.config.id]: 2 })
        assert.notEqual(mode().key, original.key, 'new attempt has its own form')
        const attempt = mode()
        snapshot.world.map_id = 100
        assert.notEqual(mode().key, attempt.key)
        snapshot.tasks = structuredClone(snapshot.tasks)
        assert(mode().use_server_hp)
        snapshot.tasks[0].nodes[0].node_id = 14
        assert(!mode().use_server_hp, 'a mutable draft must see controller expiry')
        assert.throws(
            () => f.call('TransformStart', { tran_id: 310095 }),
            (e) => e.code === ErrorCode.InvalidLogic,
        )
        const packets = start(),
            transform = decode(packets.find((p) => p.id === 10790))
        guid = transform.detail_data.hero_id
        // Current0600e221 selects enemy_pack300071.templateID=1, then
        //3001001 at level1: float32(9379*95/10000)=89.100502 -> wire89.
        assert.equal(transform.cur_level, 1)
        assert.equal(transform.detail_data.hp, 89)
        assert.notEqual(ownerBefore.hp, 89)
        assert(packets.findIndex((p) => p.id === 10009) < packets.findIndex((p) => p.id === 10790))
        assert(packets.findIndex((p) => p.id === 10790) < packets.findIndex((p) => p.id === 10791))
        assert.equal(f.state().world.transform.max_hp, 89)
        assert.equal(f.state().world.transform.use_server_hp, true)
        const before = f.state(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...rest) {
                if (name === 'CSProtoObjBattleInfoSync' && data.infos?.some((r) => r.uuid === guid))
                    throw Error('transform-life-encode')
                return publish.call(this, name, data, ...rest)
            }
            assert.throws(() => hurt(1, -1), /transform-life-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(
            f.state(),
            before,
            'deferred shallow draft must not mutate world.transform or consume damage index',
        )
        const hit = hurt(1, -1),
            life = hit.find((p) => p.id === 10009),
            echo = hit.find((p) => p.id === 10706)
        assert(life && echo && hit.indexOf(life) < hit.indexOf(echo))
        assert.equal(decode(life).infos.find((r) => r.uuid === guid).hp, 88)
        assert.equal(decode(echo).battle_info[0].hurt_info.cur_hp, 88)
        assert.equal(f.state().world.transform.hp, 88)
        assert.equal(f.state().combat.entities[guid].hp, 88)
        assert.equal(f.state().combat.entities[guid].alive_state, 0)
        assert.equal(decode(hurt(1, -1).find((p) => p.id === 10706)).battle_info[0].hurt_info.cur_hp, 88)
        assert.equal(f.state().world.transform.hp, 88)
        assert.throws(() => hurt(1, -2), /Conflicting combat damage index/)
        const repeat = start()
        assert.equal(decode(repeat.find((p) => p.id === 10790)).detail_data.hero_id, guid)
        assert.equal(f.state().world.transform.hp, 88, 'retransmitting start cannot heal the same instance')
        edit((s) => {
            s.tasks.find((r) => r.task_id === 500002).nodes = [makeNode(graph, 7, s)]
        })
        start()
        assert.equal(f.state().world.transform.guid, guid, 'one controller spans its override nodes')
        assert.equal(f.state().world.transform.hp, 88)
        hurt(2, 10000)
        assert.equal(f.state().world.transform.hp, 89, 'server ignores client cur_hp and bounds healing')
        hurt(3, -10000)
        assert.equal(f.state().world.transform.hp, 0)
        assert.equal(f.state().combat.entities[guid].alive_state, 1)
        hurt(4, 1)
        assert.equal(f.state().world.transform.hp, 0, 'ordinary HP delta is not a revival channel')
        assert.deepEqual(
            f.state().player.heros_info.battle_infos.find((r) => r.hero_id === owner),
            ownerBefore,
        )
        f.call('TransformEnd')
        const stale = hurt(5, -1)
        assert(!stale.some((p) => [10009, 10706].includes(p.id)))
        f.call('SkillStop', { unit_id: guid, skill_id: '30007102', op_time: '0' })
        assert.equal(f.state().world.transform, undefined)
        edit((s) => {
            s.tasks = []
        })
        const local = f.call('TransformStart', { tran_id: 310095 })
        assert(!local.some((p) => p.id === 10009), 'ordinary local-HP callers keep their existing creation contract')
        assert.equal(f.state().world.transform.use_server_hp, false)
        const localGuid = f.state().world.transform.guid
        edit((s) => {
            const oldMap = s.world.map_id
            s.world.map_id = oldMap === 100 ? 200 : 100
            beginSceneTransition(s, oldMap, 1800000000, 256)
            delete s.combat
        })
        hurt(6, -1, localGuid)
        assert.equal(
            f.state().combat.entities[localGuid],
            undefined,
            'late previous-map form damage cannot rebuild the actor',
        )
    } finally {
        f.store.close()
    }
})
