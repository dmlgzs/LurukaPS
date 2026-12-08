import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'

test('current finite rest consumes one boolean outcome, defaults omitted zero and replays only the same transport frame', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growup-rest-current-')),
        file = path.join(dir, 'private.sqlite'),
        account = 'growup-rest-current',
        rows = tables.get('game_events_cul_rest').filter((row) => row.systemId === 60001),
        target = rows.find((row) => row.type === 3 && row.weight > 0),
        total = rows.reduce((sum, row) => sum + row.weight, 0),
        draw = rows.slice(0, rows.indexOf(target)).reduce((sum, row) => sum + row.weight, 0)
    let store,
        game,
        session = {},
        seq = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0 })
        },
        frame = (name, data = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return { id: e.id, seq: seq++, payload: e.req ? protocol.encode(e.req, data) : Buffer.alloc(0) }
        },
        call = (name, data = {}) => game.dispatch(session, frame(name, data)),
        state = () => store.load(session.id).state,
        data = () => state().activities[60001].growup,
        disk = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
    try {
        build()
        call('EnterGame', { open_id: account })
        store.transact(session.id, 0, (s) => {
            // Trusted existing admission, not a replay of three main/guide
            // tasks. Refresh their real permanent system projection too.
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            game.systemUnlocks.prepare(s)
        })
        assert(!state().player.basic_info.lock_system.includes(34))
        call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        store.transact(session.id, 0, (s) => {
            // Legitimate exhausted/low-mood checkpoint before one real rest.
            const g = s.activities[60001].growup
            g.growup_stamina.stamina = 20
            g.growup_mood.mood_level = 1
        })
        game.rng = (maximum) => (maximum === total ? draw : 0)
        const rest = call('ActivityGrowUpRestReq', { activity_id: 60001 }),
            restEntry = protocol.byName.get('CSProtoActivityGrowUpRestReq')
        assert.equal(decode(rest.find((p) => p.id === restEntry.id)).rest_id, target.rest)
        assert.equal(data().rest_interact_pending_id, target.rest)
        assert.equal(data().action_count, 0)
        assert.equal(
            data().growup_stamina.stamina,
            20,
            'official10412 opens the interaction without granting its recovery',
        )
        assert.equal(data().rest_interact_chance, 0)
        const waiting = structuredClone(data())
        call('ActivityGrowUpRestReq', { activity_id: 60001 })
        assert.deepEqual(data(), waiting, 'pending interaction does not grant a second stamina refill')
        const before = state(),
            saved = disk()
        assert.throws(
            () =>
                call('ActivityGrowUpRestInteractSubmitReq', {
                    activity_id: 60001,
                    rest_id: target.rest,
                    add_mood_val: 2,
                }),
            { code: ErrorCode.InvalidArgument },
        )
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const encode = protocol.encode,
            sync = protocol.byName.get('CSProtoActivitySync'),
            cache = session.syncCache,
            cacheImage = structuredClone(cache)
        protocol.encode = function (type, value) {
            if (type === sync.rsp) throw Error('growup-rest-sync-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(
                () => call('ActivityGrowUpRestInteractSubmitReq', { activity_id: 60001, rest_id: target.rest }),
                /growup-rest-sync-codec/,
            )
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        assert.strictEqual(session.syncCache, cache)
        assert.deepEqual(session.syncCache, cacheImage)
        const request = frame('ActivityGrowUpRestInteractSubmitReq', { activity_id: 60001, rest_id: target.rest }),
            replay = new ReplayWindow()
        let response
        const send = () => {
            const prior = replay.find(request)
            if (prior) return prior
            response = game.dispatch(session, request)
            const wire = response.map((p) => encodeFrame(p, p.payload))
            replay.save(request, wire)
            return wire
        }
        const wire = send(),
            done = structuredClone(data()),
            committed = disk()
        assert.equal(done.rest_interact_pending_id, 0)
        assert.equal(done.growup_stamina.stamina, 100, 'official10419 applies the configured recovery once')
        assert.equal(done.growup_mood.mood_level, waiting.growup_mood.mood_level)
        assert.equal(done.action_count, 1)
        const syncIndex = response.findIndex((p) => p.id === sync.id),
            ack = response.findIndex((p) => p.id === request.id)
        assert(syncIndex >= 0 && syncIndex < ack)
        assert.deepEqual(send(), wire)
        assert.deepEqual(data(), done)
        assert.deepEqual(disk(), committed)
        assert.throws(() => call('ActivityGrowUpRestInteractSubmitReq', { activity_id: 60001, rest_id: target.rest }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(data(), done, 'a new sequence without an accepted pending action is not another rest')
        store.close()
        store = null
        session = {}
        build()
        call('EnterGame', { open_id: account })
        assert.deepEqual(data(), done)
        game.rng = (maximum) => maximum - 1
        const ordinary = call('ActivityGrowUpRestReq', { activity_id: 60001 }),
            ordinaryReply = decode(ordinary.find((p) => p.id === restEntry.id))
        assert.equal(
            ordinaryReply.rest_id,
            rows.find((row) => row.type === 1).rest,
            'a consumed phase budget cannot roll the interaction again',
        )
        assert.equal(data().rest_interact_pending_id, 0)
        call('ActivityGrowUpResetReq', { activity_id: 60001 })
        assert.equal(data().rest_interact_chance, tables.get('game_events_cul').find((r) => r.Id === 60001).diceamount)
        call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        store.transact(session.id, 0, (s) => {
            const entry = s.activities[60001]
            // Old server already granted80 to an initial10 before pausing.
            entry.growup.growup_stamina.stamina = 90
            entry.growup.rest_interact_pending_id = target.rest
            entry.growup.rest_interact_chance = 0
            delete entry.growupRuntime.pendingRestRewardId
        })
        call('ActivityGrowUpRestInteractSubmitReq', { activity_id: 60001, rest_id: target.rest })
        assert.equal(
            data().growup_stamina.stamina,
            90,
            'a legacy already-paid pending rest does not receive a second recovery',
        )
    } finally {
        store?.close()
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
