import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { growupEventPresentation } from '../src/growup-event-presentation.js'
import { committedPlayer } from './helpers/committed-player.js'

test('10413 daily settlement selects one weighted fixed event per location and10400 does not overlap old offers', () => {
    const f = qualifiedGrowupFixture('growup-event-location-current')
    try {
        const rows = new Map(f.tables.get('game_events_cul_event').map((row) => [row.id, row]))
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted end-of-day checkpoint; no complete opening replay.
            s.activities[60002].growup.action_count = 2
        })
        const packets = f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 1 }),
            syncId = f.protocol.byName.get('CSProtoActivitySync').id,
            packet = packets.find((p) => p.id === syncId),
            data = f.protocol
                .decode(f.protocol.byId.get(syncId).rsp, packet.payload)
                .activitys.find((row) => row.id === 60002).data.grow_up,
            offers = data.event_datas.filter((row) => !row.finish),
            positions = offers.map((row) => rows.get(row.event_id).postype)
        assert.equal(data.cur_growup_stage, 2)
        assert.equal(new Set(positions).size, positions.length)
        assert(
            offers.some((row) => row.event_id === 3001),
            'keep the authored first market event',
        )
        const rival = f.tables
            .get('game_events_cul_event')
            .filter((row) => row.systemId === 60002 && row.eventType === 2 && row.postype === 11)
        assert(rival.length > 1)
        assert.equal(offers.filter((row) => rival.some((r) => r.id === row.event_id)).length, 1)
        const current = f.entry().growup,
            before = structuredClone(current)
        f.game.activities.growup.populateEvents(current, 60002, () => {
            throw Error('pending locations rerolled')
        })
        assert.deepEqual(current, before)
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.activities[60002].growup.event_datas,
            before.event_datas,
        )
    } finally {
        f.store.close()
    }
})

test('legacy overlapping events preserve history, durations and entered step while projecting one offer per anchor', () => {
    const f = qualifiedGrowupFixture('growup-event-location-legacy')
    try {
        const a = { event_id: 3413, finish: false, duration: 2, cur_step: 3413000 },
            b = { event_id: 3451, finish: false, duration: 1, cur_step: 3451000 },
            done = { ...a, finish: true },
            g = { event_datas: [a, b, done], cur_event_data: { event_id: b.event_id, cur_step: 3451001 } },
            before = structuredClone(g)
        const view = growupEventPresentation(f.game.activities.tables, g)
        assert.deepEqual(view, [b, done])
        assert.deepEqual(g, before, 'projection must not rewrite private event clocks or steps')
        const completed = { ...g, event_datas: [a, { ...b, finish: true }, done], cur_event_data: undefined }
        assert.deepEqual(growupEventPresentation(f.game.activities.tables, completed), completed.event_datas)
    } finally {
        f.store.close()
    }
})
