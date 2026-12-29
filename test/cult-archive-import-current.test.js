import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { copyPlayerState } from '../src/player-copy.js'
import { importCultTrialHistory } from '../src/cult-trial-history.js'
import { permanentRunGuid } from '../src/growup-initial-perks.js'

const slot = {
    archive_id: 1,
    guid: '126458664057044996',
    final_score: '12165',
    starting_id: 101,
    ending_id: 101,
    archive_time: '1796669052',
    growup_train_attr: [1103, 830, 687, 634].map((attr_value, i) => ({ attr_id: 101 + i, attr_value, cur_node: 0 })),
    skill_tree_data: {
        chains: [],
        unlocked_nodes: [
            201, 301, 102, 401, 101, 202, 103, 402, 302, 204, 203, 504, 105, 104, 503, 502, 501, 403, 106, 303, 304,
            404, 505, 205,
        ],
    },
    assist_chars: [{ assist_char_id: 100, bond: 234, is_bond_train: true }],
}
const payload = (...archive) => ({ data: [{ activity_id: 60001, history_trail_stage: 4, archive }] })
test('9616 imported slots remap by owner, leave later run IDs free and enter 9610 without a live growup', (t) => {
    const f = petModelFixture('slot-source')
    t.after(() => f.store.close())
    const owner = 1234567890
    const skipped = [],
        entry = { opened: 1796669052, claims: [] }
    const entries = { 60001: entry }
    const msg = payload(slot, { ...slot, archive_id: 2, guid: '9007199254740993', final_score: '7999' })
    msg.data[0].trails = [{ trail_id: 101, score: '6000', star: 3, guid: slot.guid, rate: 10000 }]
    importCultTrialHistory(f.game.activities, entries, [msg], skipped, owner, 1797342616)
    assert.equal(skipped.length, 1)
    assert.equal(entry.growupArchive.archive.length, 1)
    const source = structuredClone(f.state())
    source.activities = entries
    source.taskRecords = [106010, 106013, 106015, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
    source.tasks = []
    source.player.basic_info.lv = 20
    const copied = copyPlayerState(f.protocol, source, owner, f.session.id)
    const saved = copied.activities[60001].growupArchive
    const expected = String((BigInt(f.session.id) << 32n) | 1n)
    assert.deepEqual(saved.archive, [{ ...slot, guid: expected }])
    assert.equal(saved.trails[0].guid, expected)
    assert.notEqual(permanentRunGuid({ growupArchive: saved }, f.session.id), expected)
    assert.equal(slot.guid, '126458664057044996')
    f.store.transact(f.session.id, 0, (s) => {
        Object.assign(s, { activities: copied.activities, taskRecords: copied.taskRecords, tasks: [] })
        s.player.basic_info.lv = 20
        f.game.systemUnlocks.prepare(s)
    })
    const session = {}
    const login = f.call('EnterGame', { open_id: f.name }, session)
    const p = login.find((p) => p.id === 9616)
    const data = f.protocol.decode(f.protocol.byId.get(9616).rsp, p.payload).data.find((d) => d.activity_id === 60001)
    assert.equal(data.archive[0].guid, expected)
    assert.equal(f.state().activities[60001].growup?.archive_guid ?? '0', '0')
    assert(!f.state().acceptedCultTrials?.[expected + ':101'])
    f.call('EnterCultTrial', { activity_id: 60001, trial_id: 306, archive_id: 1 }, session)
    assert.equal(f.state().world.map_id, 6557)
    assert.equal(f.state().cultTrial.archive.guid, expected)
    assert.equal(f.state().cultTrial.archive.final_score, '12165')
    assert(f.state().cultTrial.heroes.length > 0)
})
test('9616 isolates bad slots, applies replacements and deletes without importing ranking or old receipts', (t) => {
    const f = petModelFixture('slot-validation')
    t.after(() => f.store.close())
    const run = (...frames) => {
        const entries = { 60001: {} },
            skipped = []
        importCultTrialHistory(f.game.activities, entries, frames, skipped, f.session.id, 1797342616)
        return { entry: entries[60001], skipped }
    }
    const invalid = payload(
        { ...slot, archive_id: 1, guid: '1', ending_id: 205 },
        { ...slot, archive_id: 2, guid: '2', skill_tree_data: { unlocked_nodes: [999999] } },
        { ...slot, archive_id: 3, guid: '3', archive_time: '1797342617' },
        { ...slot, archive_id: 4 },
    )
    invalid.data[0].rank_permyriad_max = 9999
    const { entry, skipped } = run(payload(slot), invalid)
    assert.equal(skipped.length, 3)
    assert.deepEqual(
        entry.growupArchive.archive.map((s) => s.archive_id),
        [4],
    )
    assert.equal(entry.growupArchive.rank_permyriad_max, 0)
    assert.equal(entry.nextGrowupGuid, 1)
    assert.equal(run(payload(slot), { del_activitys: [60001] }).entry.growupArchive, undefined)
    assert.equal(run(payload(slot, { ...slot, archive_id: 2 })).entry.growupArchive, undefined)
    assert.equal(run(payload(slot, { ...slot, guid: '2' })).entry.growupArchive, undefined)
})
