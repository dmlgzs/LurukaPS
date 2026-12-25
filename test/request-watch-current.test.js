import assert from 'node:assert/strict'
import test from 'node:test'
import { configuration } from '../src/config.js'
import { readDraftBranch, readDraftField } from '../src/dirty-rows.js'
import { Game } from '../src/game.js'
import { battlePassPeriod, notifyBattlePassTasks } from '../src/battle-pass-tasks.js'
import { activePeriod, notifyActive } from '../src/daily-active.js'
import { journeyPeriod, notifyJourney } from '../src/journey.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { queryDraft } from '../src/query-draft.js'
import { requestChecks, requestWatch } from '../src/request-watch.js'
import { petView } from '../src/roster-draft.js'
import { Store } from '../src/store.js'
import { teamRouteIndex } from '../src/team-v2-route-index.js'
import { TeamV2Service } from '../src/team-v2.js'
import { worldView } from '../src/world-object-draft.js'

const base = () => ({
    player: { basic_info: { id: 1, lv: 20 }, heros_info: { heros: [{ guid: 1 }] } },
    pets: [{ guid: '9' }],
    worldObjects: { '1:2': { complete: false } },
    taskRecords: [{ task_id: 5, count: 1 }],
    journey: { traceId: 0 },
    count: 0,
})
const draft = (state) => queryDraft(state, false, true).state
const game = { tables: {} }
// Runs `observe` for one request and tells whether it was looked at again.
function requests(session = { id: 1, token: 'a' }) {
    return (source, observe, { change = () => {}, now = 100, clock, on = game, context = {} } = {}) => {
        const state = draft(source)
        change(state)
        let calls = 0
        const c = { ...context, id: 1, tables: on.tables, now, state },
            value = requestWatch(on, session, source).check(
                'check',
                c,
                (view) => {
                    calls++
                    return observe(view)
                },
                clock,
            )
        return { calls, value, state }
    }
}

test('an idle check waits for a change of anything it read', () => {
    const run = requests(),
        observe = (c) => {
            const player = readDraftBranch(c.state, 'player')
            return (
                readDraftField(player, 'basic_info').lv > 50 ||
                readDraftField(player, 'heros_info').heros.length > 1 ||
                readDraftField(c.state, 'taskRecords').some((row) => row.task_id === 7) ||
                petView(c.state).length > 1 ||
                !!worldView(c.state)['1:2'].complete ||
                c.state.count > 5 ||
                Object.hasOwn(c.state, 'marker') ||
                readDraftField(c.state, 'missing') !== undefined
            )
        },
        source = base()
    assert.deepEqual([run(source, observe).calls, run(source, observe).calls], [1, 0])
    assert.equal(run({ ...source, unrelated: 1 }, observe).calls, 0)
    assert.equal(run(source, observe, { change: (s) => void (s.unrelated = [1]) }).calls, 0)
    assert.equal(run(source, observe, { now: 9999 }).calls, 0, 'it never read the time')
    for (const change of [
        (s) => void (s.player.basic_info.lv = 21),
        (s) => void s.player.heros_info.heros.push({ guid: 2 }),
        (s) => void s.taskRecords.push({ task_id: 6 }),
        (s) => void s.pets.push({ guid: '10' }),
        (s) => void (s.worldObjects['1:2'].complete = true),
        (s) => void s.count++,
        (s) => void (s.marker = undefined),
        (s) => void (s.missing = 1),
    ]) {
        assert.equal(run(source, observe, { change }).calls, 1, String(change))
        // The same change once it has been stored, then nothing new.
        const stored = structuredClone(source)
        change(stored)
        assert.equal(run(stored, observe).calls, 1, String(change))
        assert.equal(run(stored, observe).calls, 0, String(change))
        assert.equal(run(source, observe).calls, 1)
    }
})

test('a result found while the request still changes its input is not kept', () => {
    const run = requests(),
        observe = (c) => readDraftField(c.state, 'taskRecords').length > 9,
        source = base()
    assert.equal(run(source, observe, { change: (s) => void (s.taskRecords[0].count = 2) }).calls, 1)
    assert.equal(run(source, observe).calls, 1)
    assert.equal(run(source, observe).calls, 0)
})

test('a check with work runs on the real state and request', () => {
    const run = requests(),
        sent = [],
        context = { push: (name) => sent.push(name) },
        source = base()
    const write = run(source, (c) => {
        c.state.taskRecords.push({ task_id: 8, count: 1 })
        return 'written'
    })
    assert.equal(write.calls, 2, 'the attempt was refused before anything happened')
    assert.equal(write.value, 'written')
    assert.equal(write.state.taskRecords.length, 2)
    assert.equal(source.taskRecords.length, 1)
    for (const observe of [
        (c) => void (c.state.count = 1),
        (c) => void delete c.state.count,
        (c) => void (c.state.journey.traceId = 1),
        (c) => void c.push('Packet'),
        (c) => void Object.keys(c.state),
        // Swallowing the refusal does not hide it.
        (c) => {
            try {
                c.state.count = 1
            } catch {}
        },
    ])
        for (let i = 0; i < 2; i++) assert.equal(run(source, observe, { context }).calls, 2, String(observe))
    assert.deepEqual(sent, ['Packet', 'Packet'])
    assert.deepEqual(source, base())
    assert.throws(
        () =>
            run(source, () => {
                throw Error('Broken save')
            }),
        /Broken save/,
    )
})

test('a check that depends on time is repeated in each new period', () => {
    const run = requests(),
        source = base(),
        observe = (c) => c.now > 1000,
        clock = (now) => Math.floor(now / 100)
    assert.equal(run(source, observe, { now: 100, clock }).calls, 1)
    assert.equal(run(source, observe, { now: 199, clock }).calls, 0)
    assert.equal(run(source, observe, { now: 200, clock }).calls, 1)
    assert.equal(run(source, observe, { now: 150, clock }).calls, 1, 'the clock went back')
    // Without a period the time cannot be trusted, so such a check always runs.
    const plain = requests()
    for (let i = 0; i < 2; i++) assert.equal(plain(source, observe).calls, 2)
})

test('nothing is remembered across accounts, logins or tables', () => {
    const session = { id: 1, token: 'a' },
        run = requests(session),
        source = base(),
        observe = (c) => c.state.count > 5
    assert.equal(run(source, observe).calls, 1)
    assert.equal(run(source, observe).calls, 0)
    assert.equal(run(source, observe, { on: { tables: {} } }).calls, 1)
    session.token = 'b'
    assert.equal(run(source, observe).calls, 1)
    session.id = 2
    assert.equal(run(source, observe).calls, 1)
})

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables)
async function play({ forget = false, verify = false, edits = [], steps = 40, step = () => 1 }, look) {
    let now = 1797359061
    const store = new Store(':memory:', { layoutVersion: 5 }),
        server = new Game(protocol, store, tables, {
            rng: (min, max) => (max === undefined ? 0 : min),
            clock: () => now,
            arenaClockMs: () => now * 1000,
            productionWorkPolicy: config.productionWorkPolicy,
            homeAutomationPolicy: config.homeAutomationPolicy,
        }),
        session = { token: '0'.repeat(48) },
        log = []
    let seq = 1
    const send = async (name, value = {}) => {
        const entry = protocol.byName.get('CSProto' + name),
            payload = entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0)
        // Other tables make every remembered check unknown.
        if (forget) requestWatch({ tables: {} }, session, {})
        const packets = await server.dispatch(session, { id: entry.id, seq: seq++, payload })
        log.push([name, ...packets.map((packet) => [packet.id, Buffer.from(packet.payload).toString('hex')])])
    }
    requestChecks.verify = verify
    try {
        await send('Login', { open_id: 'watch' })
        store.setOnline(session.id, true, session.token)
        await send('EnterGame', { open_id: 'watch' })
        await send('MapLoadFinish')
        for (let i = 0; i < steps; i++) {
            now += step(i)
            const edit = i % 3 === 2 && edits[Math.floor(i / 3)]
            if (edit) store.transact(1, 0, (state) => void edit(state))
            await send('GamePause', { operate: i % 2 === 0, game_time: String(now) })
        }
        look?.(store.load(1).state, now)
        // The random token and login times are the same in every run.
        return { log: log.slice(2), state: store.load(1).state }
    } finally {
        requestChecks.verify = false
        store.close()
    }
}
async function atFixedTime(run) {
    const clock = Date.now
    Date.now = () => 1797359061000
    try {
        return await run()
    } finally {
        Date.now = clock
    }
}

test('requests that skip checks answer and store what full checks do', () =>
    atFixedTime(async () => {
        const finished = tables
            .get('task')
            .slice(0, 400)
            .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
        const edits = [
            (s) => (s.player.basic_info.lv = 30),
            (s) => (s.dailyActive.day.counts[11006] = 200),
            (s) => (s.dailyActive.day.active = 60),
            (s) => (s.taskRecords = [...(s.taskRecords ?? []), ...finished]),
            (s) => s.player.heros_info.heros.forEach((hero) => (hero.hero_lv = 60)),
            (s) => (s.world.weather = 1),
            (s) => (s.home.stage = 9),
            (s) => delete s.escBackground,
            (s) => delete s.socialWheel,
            (s) => s.tasks.forEach((task) => task.nodes.forEach((node) => (node.node_values = [7]))),
            (s) => (s.journey.windowShow = 1),
        ]
        const step = (i) => (i % 5 === 4 ? 50000 : 1),
            full = await play({ forget: true, edits, step }),
            skipping = await play({ edits, step }),
            checked = await play({ verify: true, edits, step })
        assert.deepEqual(skipping.log, full.log)
        assert.deepEqual(skipping.state, full.state)
        assert.deepEqual(checked.log, full.log)
        const sent = new Set(full.log.flatMap(([, ...packets]) => packets.map(([id]) => protocol.byId.get(id).name)))
        for (const name of [
            'SCProtoEscBackgroundUnlockBgs',
            'SCProtoSocialEmoticonsSyncInfo',
            'CSProtoDailyActiveInfoSync',
            'CSProtoActiveTaskComplete',
            'CSProtoTaskSync',
            'SCProtoBattlePassBatchTaskSync',
            'CSProtoHomeSync',
        ])
            assert.ok(sent.has(name), `${name} was really triggered`)
    }))

test('time alone never brings work in a period that was already checked', () =>
    atFixedTime(async () => {
        let source, start
        await play({ steps: 3 }, (state, now) => {
            source = state
            start = now
        })
        const checks = {
            active: [notifyActive, activePeriod],
            journey: [(c) => notifyJourney(c, 'CSProtoGamePause'), journeyPeriod],
            'battle-pass': [notifyBattlePassTasks, battlePassPeriod],
        }
        // Years of changing rotations, seasons and survey days, around each full hour.
        const times = []
        for (let day = -900; day < 400; day += 13)
            for (const hour of [0, 4, 5, 10, 12])
                for (const second of [-1, 0, 1])
                    times.push(start - (start % 86400) - 8 * 3600 + day * 86400 + hour * 3600 + second)
        requestChecks.verify = true
        try {
            for (const [name, [observe, period]] of Object.entries(checks)) {
                const session = { id: 1, token: 'a' }
                let base = source,
                    kept = 0
                for (const now of times) {
                    const clock = (at) => period(tables, at)
                    for (let i = 0; i < 3; i++) {
                        const { state } = queryDraft(base, false, true)
                        let calls = 0
                        requestWatch({ tables }, session, base).check(
                            name,
                            { id: 1, tables, now, state, push() {}, pushBefore() {} },
                            (c) => (calls++, observe(c)),
                            clock,
                        )
                        // What a check wrote is stored before the next request.
                        if (calls > 1) base = structuredClone(state)
                        // Verification repeats a skipped check once.
                        else if (calls === 1) kept++
                    }
                }
                assert.ok(kept > times.length, name)
            }
        } finally {
            requestChecks.verify = false
        }
    }))

test('only a player known to be in no team skips the team check', () => {
    const store = new Store(':memory:', { layoutVersion: 5 })
    new TeamV2Service(store, tables)
    const index = teamRouteIndex(store.db),
        join = () => store.db.prepare('INSERT INTO team_v2_members(player_id,team_id,site) VALUES(1,7,1)').run(),
        leave = () => store.db.prepare('DELETE FROM team_v2_members WHERE player_id=1').run(),
        inside = (action = () => {}) =>
            store.db.transaction(() => {
                action()
                return index.solo(1)
            })()
    try {
        assert.equal(index.solo(1), true)
        assert.equal(inside(), true)
        assert.equal(inside(join), false)
        assert.equal(inside(), false, 'not refreshed yet, so the full check still runs')
        assert.equal(index.solo(1), false)
        assert.equal(index.solo(2), true)
        assert.throws(() =>
            store.db.transaction(() => {
                leave()
                assert.equal(index.solo(1), false)
                throw Error('rollback')
            })(),
        )
        assert.equal(inside(), false)
        assert.equal(index.solo(1), false, 'the rolled back removal never counted')
        leave()
        assert.equal(index.solo(1), true)
        assert.equal(inside(), true)
    } finally {
        store.close()
    }
})
