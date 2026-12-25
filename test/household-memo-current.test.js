import assert from 'node:assert/strict'
import test from 'node:test'
import { configuration } from '../src/config.js'
import { readDraftBranch, readDraftField } from '../src/dirty-rows.js'
import { Game } from '../src/game.js'
import {
    householdCalm,
    householdChecks,
    householdInputs,
    productionIdle,
    rememberHousehold,
} from '../src/household-memo.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { queryDraft } from '../src/query-draft.js'
import { Store } from '../src/store.js'

const base = () => ({
    player: { basic_info: { id: 1, lv: 20 } },
    pets: [{ guid: '9', work_build: 3 }],
    homeRevision: 4,
    home: {
        level: 2,
        builds: [{ guid: 3, build_type: 24 }],
        technology: { levels: { 4: { level: 1 } } },
        collectionProduction: { 3: { pet: '9', clocks: [{ product: 1, next: 150, seconds: 60 }] } },
        productionJobs: {},
        productionWork: { settledAt: 100, nextAt: null, jobs: {} },
    },
})
const draft = (state) => queryDraft(state, false, true).state

test('an unchanged household is calm only until its next deadline', () => {
    const session = { id: 1 },
        game = { tables: {}, productionWorkPolicy: {}, homeAutomationPolicy: {} },
        state = base(),
        calm = (now, change = () => {}, on = game) => {
            const next = draft(state)
            change(next)
            return !!householdCalm(on, session, householdInputs(next), now)
        }
    assert.equal(calm(100), false)
    rememberHousehold(game, session, draft(state), householdInputs(draft(state)), 100, false, 1000)
    assert.equal(calm(100), true)
    assert.equal(calm(149), true)
    assert.equal(calm(150), false, 'the collection is due')
    assert.equal(calm(99), false, 'the clock went back')
    for (const change of [
        (s) => void (s.home.level = 3),
        (s) => void (s.home.builds[0].status = 1),
        (s) => void (s.home.technology.levels[4].level = 2),
        (s) => void (s.home.somethingNew = 1),
        (s) => void delete s.home.productionJobs,
        (s) => void (s.pets[0].work_build = 5),
        (s) => void (s.player.basic_info.lv = 21),
        (s) => void s.homeRevision++,
        (s) => void (s.homeExchange = { box: [] }),
    ])
        assert.equal(calm(120, change), false, String(change))
    assert.equal(
        calm(120, () => {}, { ...game, tables: {} }),
        false,
    )
    assert.equal(
        calm(120, () => {}, { ...game, homeAutomationPolicy: {} }),
        false,
    )
    // The production clock follows every request and an opened copy is equal.
    assert.equal(
        calm(120, (s) => void (s.home.productionWork.settledAt = 119)),
        true,
    )
    assert.equal(
        calm(120, (s) => void s.home.builds[0].guid),
        true,
    )
})

test('a household with an unknown clock is never remembered', () => {
    const session = { id: 1 },
        game = { tables: {} },
        state = base()
    state.home.collectionProduction[3].clocks[0].next = NaN
    rememberHousehold(game, session, state, householdInputs(state), 100, false, 1000)
    assert.equal(householdCalm(game, session, householdInputs(state), 101), undefined)
})

test('queued production always keeps its full settlement', () => {
    const state = base()
    assert.equal(productionIdle(state), true)
    state.home.productionJobs = { 5: [] }
    assert.equal(productionIdle(state), true)
    state.home.productionJobs = { 5: [{ start: 1, seconds: 9, count: 2 }] }
    assert.equal(productionIdle(state), false)
    state.home.productionJobs = {}
    state.home.productionWork.nextAt = 200
    assert.equal(productionIdle(state), false)
})

test('an opened branch is read in place and shows its latest values', () => {
    const source = base(),
        state = draft(source)
    assert.equal(readDraftBranch(state, 'home'), source.home, 'an untouched branch stays borrowed')
    state.home.level = 7
    const home = readDraftBranch(state, 'home')
    assert.equal(readDraftBranch(state, 'home'), home)
    assert.equal(home.level, 7)
    assert.equal(readDraftField(home, 'builds'), source.home.builds, 'other fields are still not copied')
    state.home.builds[0].status = 5
    assert.equal(readDraftField(home, 'builds')[0].status, 5)
    assert.equal(source.home.builds[0].status, undefined)
    // Plain states without a draft work the same way.
    assert.equal(readDraftBranch(source, 'home'), source.home)
    assert.equal(readDraftBranch(undefined, 'home'), undefined)
})

test('requests that skip the household answer and store what full passes do', async () => {
    const config = configuration(),
        protocol = new Protocol(config.base),
        tables = new Tables(config.tables)
    async function play({ forget = false, verify = false }) {
        let now = 1797359061
        const store = new Store(':memory:', { layoutVersion: 5 }),
            game = new Game(protocol, store, tables, {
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
            // Another table object makes every remembered household unknown.
            if (forget) rememberHousehold({}, session, base(), householdInputs(base()), 1, false, 1)
            const packets = await game.dispatch(session, { id: entry.id, seq: seq++, payload })
            log.push(name, ...packets.map((packet) => [packet.id, Buffer.from(packet.payload).toString('hex')]))
        }
        householdChecks.verify = verify
        try {
            await send('Login', { open_id: 'home' })
            store.setOnline(session.id, true, session.token)
            await send('EnterGame', { open_id: 'home' })
            await send('MapLoadFinish')
            for (let i = 0; i < 24; i++) {
                now += i < 12 ? 1 : 7000
                if (i === 6) store.transact(1, 0, (state) => void (state.home.level = 3))
                await send('GamePause', { operate: i % 2 === 0, game_time: String(now) })
            }
            // The random token and login times are the same in every run.
            return { log: JSON.stringify(log.slice(2)), state: store.load(1).state }
        } finally {
            householdChecks.verify = false
            store.close()
        }
    }
    const clock = Date.now
    Date.now = () => 1797359061000
    try {
        const full = await play({ forget: true }),
            skipping = await play({}),
            checked = await play({ verify: true })
        assert.equal(skipping.log, full.log)
        assert.deepEqual(skipping.state, full.state)
        assert.equal(checked.log, full.log)
    } finally {
        Date.now = clock
    }
})
