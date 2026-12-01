import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'

test('current full reconnect announces type3 applies9853 and snapshots before successful5001 while normal login stays unchanged', () => {
    const f = petModelFixture('task-full-reconnect-current'),
        { protocol } = f,
        encode = protocol.encode
    const entry = (name) => protocol.byName.get('CSProto' + name)
    const decode = (packets, name) => {
        const e = entry(name),
            packet = packets.find((p) => p.id === e.id)
        assert(packet, name)
        return protocol.decode(e.rsp, packet.payload)
    }
    try {
        assert(!f.entryPackets.some((p) => p.id === entry('EnterGameType').id))
        assert.equal(decode(f.entryPackets, 'EnterGame').reconnect, false)
        const before = f.state(),
            request = { open_id: f.name, reconnect: true }
        protocol.encode = function (name, value) {
            if (name === entry('EnterGameType').rsp) throw Error('full reconnect announcement rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('EnterGame', request, {}), /full reconnect announcement rollback/)
        protocol.encode = encode
        assert.deepEqual(f.state(), before)
        const packets = f.call('EnterGame', request, {}),
            ids = packets.map((p) => p.id),
            reply = decode(packets, 'EnterGame'),
            tasks = decode(packets, 'TaskSync').tasks
        assert.equal(ids[0], entry('EnterGameCallbackStart').id, 'Keep the CRC callback first')
        assert.equal(ids[1], entry('EnterGameType').id)
        assert.equal(decode(packets, 'EnterGameType').enter_type, 3)
        assert.equal(ids.filter((id) => id === entry('EnterGameType').id).length, 1)
        assert.equal(ids.at(-1), entry('EnterGame').id)
        assert(ids.indexOf(entry('EnterGameType').id) < ids.indexOf(entry('TaskSync').id))
        assert(ids.indexOf(entry('TaskSync').id) < ids.indexOf(entry('EnterGame').id))
        assert(reply.reconnect && reply.data)
        assert(tasks.length > 0)
        assert.deepEqual(
            tasks.map((t) => t.task_id).sort(),
            f
                .state()
                .tasks.map((t) => t.task_id)
                .sort(),
        )
        assert.equal(reply.data.basic_info.lv, before.player.basic_info.lv)
        assert(!reply.data.attr_infos.attrs.some((a) => a.attr_id === 205))
        assert.equal(decode(packets, 'HomeSync').technology.point, 0)
        const repeated = f.call('EnterGame', request, {})
        assert.equal(repeated.at(-1).id, entry('EnterGame').id)
        assert.deepEqual(decode(repeated, 'TaskSync').tasks, tasks)
        f.store.flushPending()
        const saved = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        )
        assert.deepEqual(saved.tasks, f.state().tasks)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
