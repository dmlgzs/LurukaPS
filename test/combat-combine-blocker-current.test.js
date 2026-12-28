import test from 'node:test'
import assert from 'node:assert/strict'
import { canBreakTarget, observeServerBreakElement } from '../src/combat-break.js'
import { hitSpFixture } from './combat-hit-sp-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'

test('a native incoming Combine does not retain a Break blocker after the active receiver is removed', () => {
    const target = '216172782113984764',
        receiver = { op: 1, uniqueId: '4294976297', tar_id: target, buff: { cfg_id: 600079 } },
        incoming = { ...receiver, op: 7, uniqueId: '4294976298' },
        battle = { elements: { [receiver.uniqueId]: receiver, [incoming.uniqueId]: incoming } },
        context = { state: { combat: battle } }
    assert.equal(canBreakTarget(context, target), false, 'the real active receiver still blocks')
    delete battle.elements[receiver.uniqueId]
    observeServerBreakElement(context, { op: 2, uniqueId: receiver.uniqueId, tar_id: target }, receiver)
    assert.equal(canBreakTarget(context, target), true, 'temporary Combine input must not remain an active blocker')
    assert.equal(battle.elements[incoming.uniqueId], incoming, 'raw input remains available for provenance')
    const replacement = { ...incoming, op: 10 }
    battle.elements[replacement.uniqueId] = replacement
    observeServerBreakElement(context, replacement, incoming)
    assert.equal(canBreakTarget(context, target), false, 'a real re-add invalidates the clean report proof')
    assert.equal(canBreakTarget(context, 'other'), true)
})

test('current v5 element reports retain active protection, incoming provenance and ACK-failure rollback', () => {
    const f = hitSpFixture('combine-break-blocker-current', { storage: { layoutVersion: 5 } }),
        encode = f.protocol.encode,
        live = String((BigInt(f.account) << 32n) | 9001n),
        incoming = String((BigInt(f.account) << 32n) | 9002n),
        target = f.targets[0],
        element = (index, op) => ({
            element_info: {
                op,
                tar_id: '1',
                uniqueId: String(index),
                ...([1, 7].includes(op) ? { buff: { cfg_id: 2, begin_time: '0', layer: 1 } } : {}),
            },
        }),
        report = (rows) =>
            f.call('BattleInfoReduce', {
                base_time: String(f.time()),
                uint64_dic: [target, '600079', live, incoming, f.heroes[0]],
                battle_info: rows,
            }),
        removal = () => [element(3, 2), { hurt_info: { from_id: '5', tar_id: '1', hp_change: 0, dmg_inc_id: 1 } }],
        allowed = (id = target) => canBreakTarget({ state: f.state() }, id)
    try {
        assert.equal(f.store.layoutVersion, 5)
        report([element(3, 1), element(4, 7)])
        assert.equal(allowed(), false)
        assert.equal(allowed(f.targets[1]), true)
        const before = f.state(),
            pending = f.store.pending.get(f.account),
            disk = committedPlayer(f.store, f.account),
            ackType = f.protocol.byId.get(10706).rsp
        let failedAck = false
        f.protocol.encode = function (name, ...args) {
            // The request shares this schema. Fail only the actual outgoing
            // hurt notification, after the removal has run in the draft.
            if (name === ackType && args[0].battle_info?.every((row) => row.hurt_info)) {
                failedAck = true
                throw Error('combine-break-ack-codec')
            }
            return encode.call(this, name, ...args)
        }
        assert.throws(() => report(removal()), /combine-break-ack-codec/)
        assert(failedAck)
        assert.deepEqual(f.state(), before)
        assert.equal(f.store.pending.get(f.account), pending)
        assert.deepEqual(committedPlayer(f.store, f.account), disk)
        f.protocol.encode = encode
        const packets = report(removal())
        assert(packets.some((packet) => packet.id === 10706))
        assert.equal(f.state().combat.elements[live], undefined)
        assert.equal(f.state().combat.elements[incoming].op, 7)
        assert.equal(allowed(), true, 'temporary Combine input must not remain an active blocker')
        assert.equal(allowed(f.targets[1]), true)
        assert.deepEqual(f.state().tasks, before.tasks)
        f.store.flushPending()
        const saved = committedPlayer(f.store, f.account).persisted
        assert.equal(saved.combat.elements[incoming].op, 7)
        assert.equal(canBreakTarget({ state: saved }, target), true)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
