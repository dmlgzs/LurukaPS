import test from 'node:test'
import assert from 'node:assert/strict'
import { isSealedWrite } from '../src/borrowed-state.js'
import { readDraftField } from '../src/dirty-rows.js'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'

test('every kind of write to sealed data is recognised on this runtime, and other mistakes are not', () => {
    const row = Object.freeze({ a: 1 }),
        list = Object.freeze([3, 1, 2]),
        caught = (write) => {
            try {
                write()
            } catch (error) {
                return error
            }
            assert.fail('The write was accepted')
        }
    for (const write of [
        () => (row.a = 2),
        () => (row.b = 2),
        () => delete row.a,
        () => Object.assign(row, { a: 3 }),
        () => Object.defineProperty(row, 'z', { value: 1 }),
        () => Object.defineProperty(row, 'a', { value: 5 }),
        () => (list[0] = 1),
        () => (list.length = 0),
        () => list.push(1),
        () => list.pop(),
        () => list.shift(),
        () => list.unshift(1),
        () => list.splice(0, 1),
        () => list.sort(),
        () => list.reverse(),
    ])
        assert.equal(isSealedWrite(caught(write)), true, write.toString())
    for (const mistake of [() => null.x, () => row.missing(), () => (null.x = 1), () => BigInt('x')])
        assert.equal(isSealedWrite(caught(mistake)), false, mistake.toString())
    assert.equal(isSealedWrite(Error('Cannot assign to read only property')), false)
})

test('a request that writes to borrowed data is discarded and redone once on a private copy', async () => {
    const f = petModelFixture('borrowed-write-redo')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.storyCampaignClears = { 10010: { count: 1, time: 1 } }
        })
        f.store.flushPending()
        let attempts = 0,
            mistake
        const reported = [],
            handler = (context) => {
                attempts++
                if (mistake) return mistake()
                // The published ledger, as every draft may borrow it.
                if (attempts === 1)
                    context.state.storyCampaignClears = Object.freeze(
                        readDraftField(context.state, 'storyCampaignClears'),
                    )
                context.state.world.weather = (context.state.world.weather ?? 0) + 1
                context.state.storyCampaignClears[10023] = { count: 1, time: 2 }
                return {}
            }
        // One report uses the battle draft, the other the ordinary one.
        for (const name of ['BattleInfoReduce', 'ChangeSign']) {
            f.game.handlers.set(f.protocol.byName.get('CSProto' + name).id, handler)
            const request = name === 'ChangeSign' ? { sign: Buffer.from('a').toString('base64') } : { battle_info: [] },
                before = structuredClone(f.state()),
                disk = committedPlayer(f.store, f.session.id)
            f.store.onBorrowedWrite = undefined
            attempts = 0
            await assert.rejects(async () => f.call(name, request), isSealedWrite)
            assert.equal(attempts, 1, 'Without a listener the write stays an error')
            assert.deepEqual(f.state(), before)
            assert.deepEqual(committedPlayer(f.store, f.session.id), disk)

            f.store.onBorrowedWrite = (id, message, error) => reported.push([id, message, error.name])
            reported.length = attempts = 0
            await f.call(name, request)
            assert.equal(attempts, 2)
            assert.deepEqual(reported, [[f.session.id, f.protocol.byName.get('CSProto' + name).id, 'TypeError']])
            assert.deepEqual(f.state().storyCampaignClears, {
                10010: { count: 1, time: 1 },
                10023: { count: 1, time: 2 },
            })
            assert.equal(f.state().world.weather, (before.world.weather ?? 0) + 1, 'The first attempt left nothing')
            f.store.flushPending()
            assert.deepEqual(
                committedPlayer(f.store, f.session.id).persisted.storyCampaignClears,
                f.state().storyCampaignClears,
            )

            // Anything else keeps its single attempt; a second refusal is final.
            const settled = structuredClone(f.state())
            for (const [fail, count] of [
                [() => assert.fail('ordinary refusal'), 1],
                [() => (Object.freeze({ a: 1 }).a = 2), 2],
            ]) {
                mistake = fail
                attempts = 0
                await assert.rejects(async () => f.call(name, request))
                assert.equal(attempts, count)
                assert.deepEqual(f.state(), settled)
            }
            mistake = undefined
            f.store.transact(f.session.id, 0, (state) => {
                delete state.storyCampaignClears[10023]
            })
            f.store.flushPending()
        }
    } finally {
        f.store.close()
    }
})
