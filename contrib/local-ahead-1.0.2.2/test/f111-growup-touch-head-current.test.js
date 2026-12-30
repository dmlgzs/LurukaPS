import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { Protocol } from '../src/protocol.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    p = new Protocol(cfg.base)

function fixture() {
    const store = new Store(':memory:'),
        session = {}
    const game = new Game(p, store, tables, { clock: () => 1800000000, randomInt: () => 0 })
    game.rng = () => 0
    let seq = 1
    const call = (name, r = {}, s = session) => {
        const e = p.byName.get('CSProto' + name)
        return game.dispatch(s, { id: e.id, seq: seq++, pushSeq: 0, payload: p.encode(e.req, r) })
    }
    call('EnterGame', { open_id: 'f111-touch-head' })
    store.transact(session.id, 0, (s) => {
        // Trusted existing admission, not a replay of the guide chain: keep the
        // real permanent system projection in sync with the recorded tasks.
        s.tasks = []
        s.player.basic_info.lv = 20
        s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
        game.systemUnlocks.prepare(s)
    })
    const state = () => store.load(session.id).state,
        entry = () => state().activities[60001],
        g = () => entry().growup,
        decode = (packets, name) => {
            const e = p.byName.get(name)
            return p.decode(e.rsp, packets.find((x) => x.id === e.id).payload)
        }
    return {
        store,
        session,
        game,
        call,
        state,
        entry,
        g,
        decode,
        start: () =>
            call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] }),
    }
}

test('10438 writes the head-pat flag once, syncs it, persists it and rejects an inactive scene or stage', () => {
    const f = fixture()
    try {
        f.start()
        const request = { activity_id: 60001 },
            scene = tables.get('game_events_cul').find((x) => x.Id === 60001).sceneID
        assert.equal(f.g().is_touch_head, 0, 'A fresh run starts untouched')

        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = scene === 1 ? 2 : 1
        })
        const wrongScene = structuredClone(f.entry())
        assert.throws(
            () => f.call('ActivityGrowUpTouchHeadReq', request),
            (error) => error.code === 21033,
        )
        assert.deepEqual(f.entry(), wrongScene, 'A wrong scene must not write the flag')

        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = scene
        })
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.rest_interact_pending_id = 1
        })
        assert.throws(
            () => f.call('ActivityGrowUpTouchHeadReq', request),
            (error) => error.code === 21033,
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.rest_interact_pending_id = 0
        })

        const encode = p.encode
        p.encode = function (type, value, ...rest) {
            if (type === 'cs.ActivitySync') throw Error('touch-head-sync-codec')
            return encode.call(this, type, value, ...rest)
        }
        try {
            assert.throws(() => f.call('ActivityGrowUpTouchHeadReq', request), /touch-head-sync-codec/)
        } finally {
            p.encode = encode
        }
        assert.equal(f.g().is_touch_head, 0, 'A failed activity sync rolls the write back')

        const packets = f.call('ActivityGrowUpTouchHeadReq', request)
        assert(
            packets.some((packet) => packet.id === 10438),
            'The null response is sent',
        )
        assert.equal(f.g().is_touch_head, 1)
        const activity = f.decode(packets, 'CSProtoActivitySync').activitys.find((x) => x.id === 60001)
        assert.equal(activity.data.grow_up.is_touch_head, 1, 'ActivitySync carries the completed flag')

        const settled = structuredClone(f.entry())
        f.call('ActivityGrowUpTouchHeadReq', request)
        assert.deepEqual(f.entry(), settled, 'A repeated request must not change state again')
        // Already touched: a pending interaction no longer blocks the repeat,
        // but the flag is not written or settled a second time.
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.rest_interact_pending_id = 1
        })
        const repeated = f.call('ActivityGrowUpTouchHeadReq', request)
        assert(repeated.some((packet) => packet.id === 10438))
        assert.equal(f.g().is_touch_head, 1)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.rest_interact_pending_id = 0
        })

        f.store.flushPending()
        assert.equal(f.store.load(f.session.id).state.activities[60001].growup.is_touch_head, 1, 'Persisted to SQL')

        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.cur_stage = 4
        })
        assert.throws(
            () => f.call('ActivityGrowUpTouchHeadReq', request),
            (error) => error.code === 21033,
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.cur_stage = 1
        })
    } finally {
        f.store.close()
    }
})

test('finishing a cultivation trial advances the stage and clears the head-pat flag', () => {
    const f = fixture()
    try {
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = tables.get('game_events_cul').find((x) => x.Id === 60001).sceneID
        })
        f.call('ActivityGrowUpTouchHeadReq', { activity_id: 60001 })
        assert.equal(f.g().is_touch_head, 1)
        while (f.g().cur_growup_trail_stage !== 1) f.call('ActivityGrowUpRestReq', { activity_id: 60001 })
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = tables.get('task').map((x) => ({ task_id: x.id, count: 1 }))
        })
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s.cultTrial, { status: 3, battle_complete: true, star: 1, attr_changes: [] })
        })
        f.call('CultTrialSwitchStep', { activity_id: 60001, trial_id: 101 })
        assert.equal(f.g().cur_stage, 2)
        assert.equal(f.g().is_touch_head, 0, 'The next stage starts with a fresh head-pat interaction')
    } finally {
        f.store.close()
    }
})

test('sweeping a cultivation trial advances the stage and clears the head-pat flag', () => {
    const f = fixture()
    try {
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            const g = s.activities[60001].growup
            Object.assign(g, { cur_growup_trail_stage: 1, select_trail_id: 101, is_touch_head: 1 })
            for (const attr of g.growup_train_attr) attr.attr_value = 1000
            s.activities[60001].growupArchive = {
                version: 1,
                archive: [],
                history_trail_stage: 0,
                endless_max_score: '0',
                endless_max_wave: 0,
                rank_permyriad_max: 0,
                trails: [{ trail_id: 101, star: 3 }],
            }
            s.tasks = []
            s.taskRecords = tables.get('task').map((x) => ({ task_id: x.id, count: 1 }))
        })
        f.call('SweepCultTrial', { activity_id: 60001, trial_id: 101 })
        assert.equal(f.g().cur_stage, 2)
        assert.equal(f.g().is_touch_head, 0)
    } finally {
        f.store.close()
    }
})
