import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'

// Current0600fb40 first clears pending damage and restores the declared phase
// base;10009 and10706 then apply the current HP. This is not a rendered HUD.
class NativePhaseView {
    phase = 0
    max = 6195
    hp = 6195
    transitions = []
    consume(protocol, target, packets) {
        for (const packet of packets) {
            const value = protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)
            if (packet.id === 10010)
                for (const info of value.infos.filter((info) => info.uuid === target)) {
                    this.phase = info.phase
                    this.max = info.max_hp
                    this.hp = info.base_hp
                    if (info.from_id !== '0') this.transitions.push(info.phase)
                }
            if (packet.id === 10009)
                for (const info of value.infos.filter((info) => info.uuid === target)) this.hp = info.hp
            if (packet.id === 10706)
                for (const row of value.battle_info ?? []) {
                    const hurt = row.hurt_info
                    if (hurt && value.uint64_dic[Number(hurt.tar_id) - 1] === target) this.hp = hurt.cur_hp
                }
        }
    }
}

test('current task boss splits weighted HP, changes phase before HP callbacks, and dies only after the final segment without losing legacy aggregate damage', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-phased-hp-')), 'private.sqlite'),
        name = 'phased-hp-current',
        target = ((4n << 56n) | 106021049n).toString(),
        view = new NativePhaseView()
    let now = 1800000000,
        seq = 1,
        session = {},
        store = new Store(file),
        game = new Game(protocol, store, tables, { clock: () => now, gmEnabled: true })
    const call = (name, request = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        values = (packets, id) =>
            packets
                .filter((p) => p.id === id)
                .flatMap((p) => protocol.decode(protocol.byId.get(id).rsp, p.payload).infos ?? []),
        encode = protocol.encode
    try {
        call('EnterGame', { open_id: name })
        call('GMCommand', { command: Buffer.from('give 1 108001 1').toString('base64') })
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 108001)
        assert(hero)
        assert.equal(tables.find('enemy', 400080).hpIndex, '2|3')
        store.transact(session.id, 0, (s) => {
            const graph = new TaskGraphs(tables).get(106021)
            s.tasks = [
                {
                    task_id: 106021,
                    start_time: now,
                    nodes: [makeNode(graph, 16, s)],
                    finish_nodes: [1, 3, 4, 9, 10, 11, 14, 15],
                    reward_nodes: [],
                },
            ]
            s.tasks[0].nodes[0].client_before = true
            s.taskEpochs[106021] = 1
            // Trusted mid-story checkpoint, including earlier completed main
            // tasks; a bare new account would otherwise start its prologue
            // during the cold login and legitimately enter a different map.
            s.taskRecords = tables
                .get('task')
                .filter((t) => t.type === 1 && t.id < 106021)
                .map((t) => ({ task_id: t.id, count: 1 }))
            s.taskSceneReceipts = { '106021:1:16': true }
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            delete s.combat
            Object.assign(s.world, {
                map_id: 100,
                pos: { x: -33740, y: 10117, z: 35659 },
                client_loaded: true,
                control_ready: hero.guid,
            })
            const manager = s.player.group_mgrs.find((m) => m.type === 1),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = group.heros.map((slot, i) => ({ hero_id: i === 0 ? hero.guid : '0', pet_id: '0' }))
            group.control = hero.guid
        })
        const hurt = (amount, index, real = amount) => ({
            base_time: String(now * 1000 + 40),
            uint64_dic: [hero.guid, target, String(200 + index), '108001020', '10800110', '900'],
            battle_info: [
                {
                    element_info: {
                        op: 1,
                        tar_id: '2',
                        uniqueId: '3',
                        buff: {
                            cfg_id: 4,
                            attacker_id: '1',
                            executor_id: '2',
                            source_id: '1',
                            creator_id: '1',
                            begin_time: '40',
                            layer: 1,
                            from_type: 1,
                            from_params: 10800110,
                        },
                        verify_info: {
                            source_type: 1,
                            source_id: '299087223',
                            op_time: '40',
                            battle_index: String(900 + index),
                            related_index: '6',
                        },
                    },
                },
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        skill_id: 5,
                        element_uniqueId: '3',
                        hp_change: amount,
                        real_damage: real,
                        cur_phase: 0,
                        dmg_inc_id: index,
                        hpLocked: false,
                    },
                },
            ],
        })
        const first = call('BattleInfoReduce', hurt(-75, 1))
        assert.equal(
            values(first, 10009).find((row) => row.uuid === target).hp,
            6120,
            'first75 HP loss must be visible below the client6195 phase cap',
        )
        view.consume(protocol, target, first)
        assert.equal(view.phase, 0)
        assert.equal(view.max, 6195)
        assert.equal(view.hp, 6120)
        assert(view.hp / view.max < 1)
        assert.equal(
            state().combat.entities[target].hp,
            15413,
            'server stores total remaining HP for statistics and capture predicates',
        )
        assert.deepEqual(state().combat.entities[target].hp_phases, [6195, 9293])
        const phaseAt = first.findIndex((p) => p.id === 10010),
            hpAt = first.findIndex((p) => p.id === 10009)
        assert(phaseAt >= 0 && phaseAt < hpAt)

        const phaseEnd = hurt(-1, 2)
        // Two accepted hits in one reduced frame cross a phase edge. Keep
        // the earlier hurt callback before10010 clears that phase's indexes.
        phaseEnd.battle_info.push(hurt(-6119, 20, -99999).battle_info[1])
        const before = state(),
            disk = sql(),
            phaseType = protocol.byId.get(10010).rsp
        protocol.encode = function (type, ...args) {
            if (type === phaseType) throw Error('phase-transition-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('BattleInfoReduce', phaseEnd), /phase-transition-codec/)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        protocol.encode = encode
        const changed = call('BattleInfoReduce', phaseEnd)
        view.consume(protocol, target, changed)
        assert.equal(view.phase, 1)
        assert.equal(view.max, 9293)
        assert.equal(view.hp, 9293, 'overkill realDamage never drains the next phase')
        assert.deepEqual(view.transitions, [1])
        assert.equal(state().combat.entities[target].alive_state, 0)
        assert.equal(state().combat.entities[target].hp, 9293)
        assert.equal(state().combat.enemyTerminals?.[target], undefined)
        assert.deepEqual(state().tasks, before.tasks, 'first depleted bar is not a task kill')
        const edge = changed.findIndex((p) => p.id === 10010),
            callbacks = changed.map((p, i) => (p.id === 10706 ? i : -1)).filter((i) => i >= 0)
        assert.equal(changed[edge + 1].id, 10009)
        assert(callbacks.length === 2 && callbacks[0] < edge && edge < callbacks[1])
        for (const at of callbacks) {
            const ack = protocol.decode(protocol.byId.get(10706).rsp, changed[at].payload)
            assert.deepEqual(ack.uint64_dic, [hero.guid, target, '10800110', '202'])
            assert.equal(ack.battle_info[0].hurt_info.skill_id, 3)
            assert.equal(ack.battle_info[0].hurt_info.element_uniqueId, '4')
        }
        assert.equal(values(call('BattleInfoReduce', phaseEnd), 10010).length, 0)
        assert.equal(state().combat.entities[target].hp, 9293)

        now += 11 // Past the native phase immunity; no native AI/story timer is executed here.
        const partial = call('BattleInfoReduce', hurt(-2685, 3))
        assert.equal(
            values(partial, 10010).length,
            0,
            'ordinary damage must not reset phaseHP/pending indexes every hit',
        )
        assert.equal(values(partial, 10009).find((row) => row.uuid === target).hp, 6608)
        store.transact(session.id, 0, (s) => {
            // Old stores keep the same aggregate HP but lack new phase metadata.
            delete s.combat.entities[target].hp_phases
            delete s.combat.hpPhasePublications
        })
        store.close()
        store = new Store(file)
        game = new Game(protocol, store, tables, { clock: () => now, gmEnabled: true })
        session = {}
        seq = 1
        const login = call('EnterGame', { open_id: name })
        assert.equal(state().world.map_id, 100, 'fixture must remain in the admitted current task scene')
        const scene = call('EnterWorldMap', { map_id: 100, reconnect: true })
        assert.equal(
            state().combat.entities[target].hp,
            6608,
            'recover phase from accepted aggregate damage without healing',
        )
        view.consume(protocol, target, [...login, ...scene])
        assert.equal(view.phase, 1)
        assert.equal(view.max, 9293)
        assert.equal(view.hp, 6608)
        assert.deepEqual(view.transitions, [1], 'initialization from_id0 must not replay phase-trigger effects')
        const ending = hurt(-6608, 4, -99999),
            final = call('BattleInfoReduce', ending)
        view.consume(protocol, target, final)
        assert.equal(view.hp, 0)
        assert.equal(state().combat.entities[target].hp, 0)
        assert.equal(state().combat.enemyTerminals[target].hp, 0)
        assert.equal(state().combat.entities[target].alive_state, 1)
        assert.equal(state().tasks.find((t) => t.task_id === 106021).nodes[0].node_values[0], 1)
        const killed = structuredClone(state().taskEvents)
        call('BattleInfoReduce', ending)
        assert.deepEqual(state().taskEvents, killed)
        assert.equal(state().combat.entities[target].hp, 0)
    } finally {
        protocol.encode = encode
        store.close()
    }
})
