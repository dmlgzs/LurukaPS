import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { expandBattleReport } from '../src/combat-state.js'
import { observeServerBreakHurt } from '../src/combat-break.js'

test('current captured ordinary hurt without verifyInfo uses its own timed damage element and synchronizes Break without changing HP settlement', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        now = 1796412449,
        game = new Game(protocol, store, tables, { clock: () => now, gmEnabled: true }),
        session = {},
        target = ((4n << 56n) | 106021049n).toString(),
        uid = '201'
    let seq = 1
    const call = (name, request = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        updates = (packets) =>
            packets
                .filter((p) => p.id === 10797)
                .flatMap((p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload).infos),
        encode = protocol.encode
    try {
        call('EnterGame', { open_id: 'ordinary-break-captured-hurt-time' })
        call('GMCommand', { command: Buffer.from('give 1 108001 1').toString('base64') })
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 108001)
        assert(hero)
        store.transact(session.id, 0, (s) => {
            // Trusted current task battle leaf; no chapter or previous attacks.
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
        const definition = enemyDefinition(tables, state(), target)
        assert.equal(definition.pack_id, 400080)
        // Reduced real frame25: retain the actual element/skill/time fields.
        // Only account-dependent IDs and runtime nonces use private equivalents.
        // The current AddDamageData producer does NOT populate Hurt.verifyInfo.
        const request = {
            base_time: '1796412449937',
            uint64_dic: [hero.guid, target, uid, '108001020', '10800110', '900'],
            battle_info: [
                {
                    element_info: {
                        op: 1,
                        tar_id: '2',
                        uniqueId: '3',
                        parentUniqueId: '0',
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
                            battle_index: '901',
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
                        hp_change: -75,
                        real_damage: -75,
                        cur_hp: 0,
                        hpLocked: false,
                        dmg_inc_id: 1,
                        change_break_val: 0,
                        is_break: false,
                    },
                },
            ],
        }
        assert.equal(request.battle_info[1].hurt_info.verify_info, undefined)
        const before = state(),
            disk = sql(),
            breakType = protocol.byId.get(10797).rsp
        protocol.encode = function (type, ...args) {
            if (type === breakType) throw Error('ordinary-break-current-notify-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('BattleInfoReduce', request), /ordinary-break-current-notify-codec/)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        protocol.encode = encode
        const packets = call('BattleInfoReduce', request),
            changed = updates(packets)
        assert.equal(changed.length, 1, 'real ordinary sender produces a Break notification')
        assert.equal(changed[0].tarId, target)
        assert(changed[0].val.val >= 0 && changed[0].val.val < changed[0].val.max_val)
        assert.equal(state().combat.entities[target].hp, definition.max_hp - 75)
        assert.deepEqual(state().tasks, before.tasks)
        const record = state().combat.breakDamageElements[uid]
        assert.equal(record.begin_time, '1796412449897')
        assert.equal(record.report_time, '1796412449897')
        const hp = state().combat.entities[target].hp,
            points = structuredClone(state().combat.breakValues[target])
        assert.equal(updates(call('BattleInfoReduce', request)).length, 0)
        assert.equal(state().combat.entities[target].hp, hp)
        assert.deepEqual(state().combat.breakValues[target], points)

        const unproven = structuredClone(state()),
            hurt = expandBattleReport(request)[1].hurt_info
        delete unproven.combat.breakDamageElements[uid].report_time
        const saved = structuredClone(unproven.combat.breakValues[target])
        observeServerBreakHurt(
            { tables, state: unproven, now, push: () => assert.fail('untimed source must not synthesize Break') },
            hurt,
        )
        assert.deepEqual(unproven.combat.breakValues[target], saved)
        for (const packet of packets) protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)

        // Exercise first-copy eviction against a full committed history, then
        // fail response encoding after the real damage and Break work.
        store.transact(session.id, 0, (s) => {
            s.combat.breakDamageElements = Object.fromEntries(
                Array.from({ length: 2048 }, (_, i) => [String(9007199254740993n + BigInt(i)), { ...record }]),
            )
        })
        const full = state(),
            fullDisk = sql(),
            next = structuredClone(request)
        next.uint64_dic[2] = '202'
        next.battle_info[1].hurt_info.dmg_inc_id = 2
        protocol.encode = function (type, ...args) {
            if (type === breakType) throw Error('full-history-notify-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('BattleInfoReduce', next), /full-history-notify-codec/)
        assert.deepEqual(state(), full, 'HP, Break, history and eviction all roll back')
        assert.deepEqual(sql(), fullDisk)
        protocol.encode = encode
        call('BattleInfoReduce', next)
        const committed = state().combat.breakDamageElements
        assert.equal(Object.keys(committed).length, 2048)
        assert.equal(committed['9007199254740993'], undefined)
        assert(committed['202'])
        assert.equal(Object.getPrototypeOf(committed), Object.prototype)

        const pending = store.pending.get(session.id),
            owned = pending.state.combat.breakDamageElements,
            pendingBefore = structuredClone(pending.state),
            pendingDisk = sql()
        next.uint64_dic[2] = '203'
        next.battle_info[1].hurt_info.dmg_inc_id = 3
        protocol.encode = function (type, ...args) {
            if (type === breakType) throw Error('owned-history-notify-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('BattleInfoReduce', next), /owned-history-notify-codec/)
        assert.equal(store.pending.get(session.id), pending)
        assert.equal(pending.state.combat.breakDamageElements, owned)
        assert.deepEqual(pending.state, pendingBefore, 'hot private-source copying keeps pending state untouched')
        assert.deepEqual(sql(), pendingDisk)
        protocol.encode = encode

        const receiptKey = (s, element, index) =>
                JSON.stringify([
                    s.combat.runtimeEpoch,
                    s.combat.serverBreaks[target].generation,
                    target,
                    element,
                    index,
                ]),
            seed = state(),
            oldKeys = Array.from({ length: 2048 }, (_, i) => receiptKey(seed, `old-element-${i}`, i + 1)),
            frame = (elements, index) => {
                const result = structuredClone(request)
                result.battle_info = []
                for (const [i, element] of elements.entries()) {
                    let slot = result.uint64_dic.indexOf(element)
                    if (slot === -1) slot = result.uint64_dic.push(element) - 1
                    const add = structuredClone(request.battle_info[0]),
                        hit = structuredClone(request.battle_info[1])
                    add.element_info.uniqueId = String(slot + 1)
                    add.element_info.verify_info.battle_index = String(904 + index + i)
                    hit.hurt_info.element_uniqueId = String(slot + 1)
                    hit.hurt_info.dmg_inc_id = index + i
                    result.battle_info.push(add, hit)
                }
                return result
            }
        store.transact(session.id, 0, (s) => {
            s.combat.serverBreakHurtReceipts = Object.fromEntries(oldKeys.map((key) => [key, true]))
        })
        const receiptBefore = state(),
            receiptDisk = sql(),
            multi = frame(['204', '205', '206'], 4)
        protocol.encode = function (type, ...args) {
            if (type === breakType) throw Error('full-receipt-notify-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('BattleInfoReduce', multi), /full-receipt-notify-codec/)
        assert.deepEqual(state(), receiptBefore, 'full receipt eviction and all damage roll back on encoding failure')
        assert.deepEqual(sql(), receiptDisk)
        protocol.encode = encode
        call('BattleInfoReduce', multi)
        const accepted = state(),
            newKeys = ['204', '205', '206'].map((id, i) => receiptKey(accepted, id, 4 + i)),
            expectedKeys = [...oldKeys.slice(3), ...newKeys]
        assert.equal(accepted.combat.entities[target].hp, receiptBefore.combat.entities[target].hp - 225)
        assert.deepEqual(Object.keys(accepted.combat.serverBreakHurtReceipts), expectedKeys)
        assert(expectedKeys.every((key) => accepted.combat.serverBreakHurtReceipts[key] === true))
        call('BattleInfoReduce', multi)
        const replayed = structuredClone(accepted)
        replayed.combat.report_count++
        assert.deepEqual(
            state(),
            replayed,
            'replaying only increments the normal report counter, not damage or receipts',
        )

        const receiptPending = store.pending.get(session.id),
            receiptMap = receiptPending.state.combat.serverBreakHurtReceipts,
            receiptPendingBefore = structuredClone(receiptPending.state),
            receiptPendingDisk = sql()
        protocol.encode = function (type, ...args) {
            if (type === breakType) throw Error('pending-receipt-notify-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('BattleInfoReduce', frame(['207'], 7)), /pending-receipt-notify-codec/)
        assert.equal(store.pending.get(session.id), receiptPending)
        assert.equal(receiptPending.state.combat.serverBreakHurtReceipts, receiptMap)
        assert.deepEqual(receiptPending.state, receiptPendingBefore)
        assert.deepEqual(sql(), receiptPendingDisk)
        protocol.encode = encode
        store.transact(session.id, 0, (s) => {
            s.combat.serverBreakHurtReceipts = Object.fromEntries([
                ['7', true],
                ...oldKeys.slice(1).map((key) => [key, true]),
            ])
        })
        call('BattleInfoReduce', frame(['208'], 8))
        const mixed = state()
        assert.deepEqual(Object.keys(mixed.combat.serverBreakHurtReceipts), [
            ...oldKeys.slice(1),
            receiptKey(mixed, '208', 8),
        ])
    } finally {
        protocol.encode = encode
        store.close()
    }
})
