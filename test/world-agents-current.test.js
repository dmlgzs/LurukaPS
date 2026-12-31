import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
const guid = (type, id, index = 0) => ((BigInt(type) << 56n) | (BigInt(index) << 32n) | BigInt(id)).toString()
function enter(name) {
    const f = petModelFixture(name)
    f.store.transact(f.session.id, 0, (s) => {
        qualifyCurrentCombatWorld(f.tables, s)
        fundCurrentCombatActors(f.tables, s)
    })
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.call('MapLoadFinish')
    return { ...f, decode: (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload) }
}

test('9179 releases only issued agents and accepts late or repeated deletion', () => {
    const f = enter('agent-release')
    try {
        const a = guid(26, 100002),
            b = guid(26, 100003)
        f.call('TryCreateWorldObj', { objs: [a, b] })
        const remove = (uids) => f.call('ClientDeleteAgent', { uids })
        const released = remove([a, guid(26, 100004)])
        assert(released.some((p) => p.id === 9179))
        for (const id of [11068, 11066])
            assert.deepEqual(
                released.filter((p) => p.id === id).map((p) => f.decode(p).agent_uid),
                [a],
            )
        assert.equal(f.state().worldObjectAoi.agents[b].active, true)
        assert.equal(f.state().worldObjectAoi.agents[a].active, false)
        assert(!remove([a]).some((p) => [11068, 11066].includes(p.id)))
        assert.throws(() => remove([b, b]), { code: ErrorCode.InvalidArgument })
        assert.equal(f.state().worldObjectAoi.agents[b].active, true)
        f.call('TryDeleteWorldObj', { u64s: [b] })
        assert.equal(f.state().worldObjectAoi.agents[b].active, false)
    } finally {
        f.store.close()
    }
})
