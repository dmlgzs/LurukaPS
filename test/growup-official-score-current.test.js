import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cult-archive-fixture.js'
import { cultivationScore } from '../src/growup-score.js'
import { ErrorCode } from '../src/error-codes.js'

test('official14575 score12165 is reproduced by approved table bands;9615 rolls back and preserves legacy completed scores', () => {
    const f = fixture('official-cultivation-score-current'),
        chars = [
            [100, 234],
            [143, 37],
            [110, 81],
            [106, 29],
            [115, 76],
            [114, 32],
            [125, 6],
            [141, 10],
            [107, 43],
            [123, 12],
            [121, 5],
            [116, 10],
            [112, 10],
        ].map(([assist_char_id, bond]) => ({ assist_char_id, bond, is_bond_train: false })),
        request = (archive_id) => ({ activity_id: 60001, starting_id: 101, archive_id }),
        snapshot = () => ({
            state: structuredClone(f.state()),
            pending: structuredClone([...f.store.pending]),
            sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        })
    try {
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.assist_chars = chars
        })
        // Trusted final examination checkpoint from the official ending book;
        // this is not a full training/event/AI replay or a live-client test.
        f.complete([1103, 830, 687, 634])
        assert.equal(f.g().final_score, '12165')
        assert.equal(f.state().activities[60001].growupRuntime.finalScoreVersion, 2)
        const score = cultivationScore(f.game.activities.growup, 60001, {
            attrs: f.g().growup_train_attr,
            chrs: f.g().assist_chars,
            trails: f.g().trails,
        })
        assert.deepEqual(score, { version: 2, attributes: 8175, assistants: 1290, examinations: 2700, total: 12165 })
        const before = snapshot(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(9616).rsp) throw Error('table-score-archive-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('ArchiveGrowupData', request(1)), /table-score-archive-codec/)
            assert.deepEqual(snapshot(), before)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('ArchiveGrowupData', request(1))
        assert(packets.findIndex((p) => p.id === 9616) < packets.findIndex((p) => p.id === 9615))
        assert.equal(f.state().activities[60001].growupArchive.archive[0].final_score, '12165')
        assert.deepEqual(f.g(), before.state.activities[60001].growup)
        assert.deepEqual(f.state().player, before.state.player)
        assert.deepEqual(f.state().pets, before.state.pets)
        f.store.transact(f.session.id, 0, (s) => {
            // Qualify an already finalized version1 LOCAL result. The upgrade
            // must neither rerate it nor change rewards to the new12165 value.
            const entry = s.activities[60001],
                g = entry.growup
            entry.growupHistoryScoreVersion = 1
            delete entry.growupRuntime.finalScoreVersion
            g.final_score = '10498'
            g.end_data.complete_end[0].top_rating = '10498'
            g.final_wins[0].score = '10498'
        })
        const legacy = snapshot()
        f.call('ArchiveGrowupData', request(2))
        assert.equal(f.g().final_score, '10498')
        assert.equal(f.g().end_data.complete_end[0].top_rating, '10498')
        assert.equal(f.g().final_wins[0].score, '10498')
        assert.equal(f.state().activities[60001].growupRuntime.finalScoreVersion, 1)
        assert.equal(
            f.state().activities[60001].growupArchive.archive.find((r) => r.archive_id === 2).final_score,
            '10498',
        )
        assert.deepEqual(f.state().player, legacy.state.player)
        assert.deepEqual(f.state().pets, legacy.state.pets)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.final_score = '999999'
        })
        const corrupt = snapshot()
        assert.throws(() => f.call('ArchiveGrowupData', request(3)), { code: ErrorCode.GameConfig })
        assert.deepEqual(snapshot(), corrupt, 'legacy compatibility still rejects an inconsistent score')
    } finally {
        f.store.close()
    }
})
