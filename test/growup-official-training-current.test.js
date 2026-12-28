import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'

test('official first five training observations keep cumulative experience, and legacy remainder checkpoints migrate once with codec rollback', () => {
    const f = achievementFixture('growup-official-training-current'),
        g = () => f.state().activities[60001].growup,
        option = () => g().train_options.find((r) => r.train_option_id === 1),
        encode = f.protocol.encode.bind(f.protocol),
        snapshot = () => ({
            state: structuredClone(f.state()),
            sql: f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            pending: structuredClone([...f.store.pending]),
        })
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        f.game.rng = () => 0
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        const expected = [1, 2, 2, 2, 3]
        // Official capture20261208022645: training request lines560,570,651,
        //659,666, with ordinary rest at579. Exp1..5 remains cumulative.
        for (let index = 0; index < 5; index++) {
            if (index === 2) {
                f.game.rng = () => 0
                f.call('ActivityGrowUpRestReq', { activity_id: 60001 })
            }
            let first = true
            f.game.rng = (maximum) => {
                if (first && maximum === 10000) {
                    first = false
                    return maximum - 1
                }
                return 0
            }
            const packets = f.call('ActivityGrowUpTrainReq', { activity_id: 60001, train_option_id: 1 }),
                entry = f.protocol.byName.get('CSProtoActivityGrowUpTrainReq'),
                reply = f.protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload)
            assert(
                [2, 3].includes(reply.train_prob_result),
                'ordinary/bond success have the same configured experience',
            )
            assert.equal(option().train_exp, index + 1)
            assert.equal(option().train_lv, expected[index])
        }
        assert.equal(g().growup_train_exp, 5)
        // The same five observations represented by the former server's
        // level2 remainder3. No draw, reward or completed fact is fabricated.
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60001],
                row = entry.growup.train_options.find((r) => r.train_option_id === 1)
            row.train_lv = 2
            row.train_exp = 3
            delete entry.growupRuntime.trainingExpVersion
        })
        const before = snapshot(),
            schema = f.protocol.byName.get('CSProtoActivityGrowUpEnterReq').rsp
        let hit = false
        f.protocol.encode = (name, value) => {
            if (name === schema) {
                hit = true
                throw Error('official-training-migration-codec')
            }
            return encode(name, value)
        }
        assert.throws(
            () => f.call('ActivityGrowUpEnterReq', { activity_id: 60001 }),
            /official-training-migration-codec/,
        )
        assert(hit)
        f.protocol.encode = encode
        assert.deepEqual(snapshot(), before)
        f.call('ActivityGrowUpEnterReq', { activity_id: 60001 })
        assert.equal(option().train_exp, 5)
        assert.equal(option().train_lv, 3)
        const runtime = f.state().activities[60001].growupRuntime
        assert.equal(runtime.trainingExpVersion, 1)
        assert.equal(runtime.trainingExpMigration.original.find((r) => r.train_option_id === 1).train_exp, 3)
        const once = structuredClone(g()),
            history = structuredClone(runtime.trainingExpMigration)
        f.call('ActivityGrowUpEnterReq', { activity_id: 60001 })
        assert.deepEqual(g(), once)
        assert.deepEqual(f.state().activities[60001].growupRuntime.trainingExpMigration, history)
        assert.equal(
            JSON.parse(snapshot().sql.state).activities[60001].growup.train_options.find((r) => r.train_option_id === 1)
                .train_exp,
            5,
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
