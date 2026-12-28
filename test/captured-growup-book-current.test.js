import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { achievementSnapshot } from '../src/achievements.js'
import { importGrowupBook, preparePermanent } from '../src/growup-permanent.js'

test('captured 10400 ending book restores 10424 and current 80003 once, without resuming or rewarding a run', () => {
    const f = petModelFixture('captured-growup-book')
    try {
        const system = f.game.activities.growup,
            entry = {},
            skipped = []
        const record = {
            id: 101,
            top_rating: '12165',
            starting_ids: [101],
            chrs: [{ assist_char_id: 100, bond: 234, is_bond_train: true }],
            attrs: [1103, 830, 687, 634].map((attr_value, index) => ({
                attr_id: 101 + index,
                attr_value,
                cur_node: 0,
            })),
            trails: [101, 201, 301].map((trail_id, index) => ({
                trail_id,
                star: 3,
                rate: 10000 + index * 2000,
                score: String(6000 + 1200 * index),
                guid: String(index + 1),
            })),
        }
        const win = { starting_id: 101, score: '12165', assist_chars: record.chrs, finish_ends: [101] }
        const data = {
            cur_starting_id: 101,
            outside_score: 700,
            end_data: { complete_end: [record, { ...record, id: 201 }] },
            final_wins: [win, { ...win, starting_id: 102 }],
        }
        importGrowupBook(system, entry, 60001, data, f.session.id, skipped)
        assert.equal(skipped.length, 2)
        assert.deepEqual(entry.growup.final_wins, [win])
        assert.equal(entry.growup.cur_starting_id, 0)
        assert.equal(entry.growup.outside_score, 0)
        assert.deepEqual(preparePermanent(system, entry, 60001, f.session.id, 1800000000).unlocked, [])
        const schema = f.protocol.byId.get(10424).rsp
        const book = f.protocol.decode(schema, f.protocol.encode(schema, system.endQuery(entry.growup, 60001)))
        assert.deepEqual(
            book.end_data.map((row) => [row.id, row.state, row.history_top_rating]),
            [[101, 1, '12165']],
        )
        const state = structuredClone(f.state())
        state.activities = { 60001: entry }
        const [achievement] = achievementSnapshot(f.tables, state, 1800000000, [4040002]).achievements
        assert.deepEqual(achievement.count, [1])
        assert.equal(achievement.finish_time, '0')
        assert.deepEqual(entry.growupPermanent.endings, {})
    } finally {
        f.store.close()
    }
})
