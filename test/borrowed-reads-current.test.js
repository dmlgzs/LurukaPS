import assert from 'node:assert/strict'
import test from 'node:test'
import { checkAchievementWrites, watchAchievementWrites } from '../src/achievement-write-sources.js'
import { configuration } from '../src/config.js'
import { activeSnapshot, notifyActive, observeActiveSession } from '../src/daily-active.js'
import { forkCombatJournal } from '../src/damage-journal.js'
import { acceptAchievementSources, forkAchievementSources, pendingAchievementSources } from '../src/dirty-rows.js'
import { prepareEscBackground } from '../src/esc-background.js'
import { exchangeClock, prepareHomeExchange } from '../src/home-exchange.js'
import { notifyJourney, observeJourney } from '../src/journey.js'
import { freezeData } from '../src/plain-data.js'
import { Tables } from '../src/player.js'
import { queryDraft } from '../src/query-draft.js'

const tables = new Tables(configuration().tables),
    now = 1800000000
const player = () => ({
    player: {
        basic_info: { id: 1, lv: 60 },
        heros_info: { heros: [], battle_infos: [] },
        soulessence_infos: { soulessences: [] },
    },
    home: { level: 10, builds: [] },
    tasks: [],
    taskRecords: [],
})
// A request over a sealed save: any write through a borrowed value throws.
const request = (base) => queryDraft(freezeData(structuredClone(base)), true, true)

test('a settled home exchange is recognised without opening it, and only then', () => {
    let picks = 0
    const run = (state, at = now) => {
        const sent = []
        const changed = prepareHomeExchange({
            tables,
            state,
            now: at,
            randomInt: (from) => (picks++, from),
            pushBefore: (name) => sent.push(name),
        })
        return { changed, sent }
    }
    const base = player()
    assert.equal(run(base).changed, true)
    assert(base.homeExchange.market && picks > 0)

    const quiet = request(base)
    picks = 0
    assert.deepEqual(run(quiet.state), { changed: false, sent: [] })
    assert(quiet.borrowed('homeExchange'))
    assert.equal(picks, 0)

    const { shippingAt, settleAt } = exchangeClock(tables, now)
    const cases = {
        'next business day': [(s) => s, settleAt + 1],
        'departed goods': [(s) => s.homeExchange.box.push({ id: 1, shippingAt: now, settleAt, day: 1 }), now],
        'changed level': [(s) => (s.player.basic_info.lv = 1), now],
        'unknown market event': [(s) => (s.homeExchange.market.eventId = -1), now],
        'stale unavailable mark': [(s) => (s.homeExchange.marketUnavailable = true), now],
        'missing history': [(s) => delete s.homeExchange.history, now],
    }
    assert(shippingAt > now)
    for (const [name, [change, at]] of Object.entries(cases)) {
        const saved = structuredClone(base)
        change(saved)
        const draft = request(saved)
        run(draft.state, at)
        assert.equal(draft.borrowed('homeExchange'), false, name)
    }
})

test('daily activity stays borrowed until a period or its notice changes', () => {
    const base = player(),
        push = []
    observeActiveSession(tables, base, now)
    notifyActive({ tables, state: base, now, pushBefore: (name) => push.push(name) })
    const image = structuredClone(base.dailyActive),
        quiet = request(base)
    observeActiveSession(tables, quiet.state, now)
    const view = activeSnapshot(tables, quiet.state, now)
    assert.equal(notifyActive({ tables, state: quiet.state, now, pushBefore: assert.fail }), undefined)
    assert(quiet.borrowed('dailyActive'))
    // The returned lists belong to the caller, not to the save.
    for (const group of view.group_infos) group.reward_ids.push(1)
    assert.deepEqual(quiet.state.dailyActive, image)

    const later = request(base)
    observeActiveSession(tables, later.state, now + 86400)
    assert.notEqual(later.state.dailyActive.day.key, image.day.key)
    assert(later.state.dailyActive.resetTypes.includes(1))
    assert.equal(later.state.dailyActive.week.loginDays.length % 7 > 0, true)
})

test('an unchanged background list is not opened', () => {
    const base = { ...player(), unlockedHeroSkins: {} }
    prepareEscBackground(tables, base)
    const quiet = request(base)
    assert.equal(prepareEscBackground(tables, quiet.state), false)
    assert(quiet.borrowed('escBackground'))
    const missing = request({ ...base, escBackground: { unlocked: [999999], tabs: { 1: { slots: [] } } } })
    prepareEscBackground(tables, missing.state)
    assert(missing.state.escBackground.unlocked.includes(999999))
})

test('write checks notice every nested change and leave hit history in blocks', () => {
    const effects = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [String(5000000000 + i), { op: 1 }])),
        base = {
            ...player(),
            world: { map_id: 1, points: [1, 2] },
            combat: forkCombatJournal({ entities: {}, elements: effects }, false, true),
        }
    base.home.farmHarvestProgress = { revision: 1 }
    const lazy = () => Object.getOwnPropertyDescriptor(base.combat, 'elements').get
    base.achievements = { entries: {} }
    acceptAchievementSources(base, tables, now, new Map())
    const original = lazy()
    assert(original)
    const sources = (change) => {
        const draft = queryDraft(base, true, true)
        forkAchievementSources(base, draft.state)
        watchAchievementWrites(draft.state, base, draft.borrowed, tables)
        change(draft.state)
        checkAchievementWrites(draft.state)
        const dirty = pendingAchievementSources(draft.state, tables, now, undefined, true)
        assert(dirty, 'the accepted baseline was lost')
        return [...dirty]
    }
    const none = sources((s) => {
        // Opened, but not changed.
        void [s.world.points, s.home.builds, s.combat.entities, s.player.basic_info]
    })
    assert.deepEqual(none, [])
    assert.equal(lazy(), original)
    for (const [source, change] of [
        ['all-world-points', (s) => s.world.points.push(3)],
        ['farm-harvest', (s) => (s.home.farmHarvestProgress = { revision: 2 })],
        ['building-placement', (s) => s.home.builds.push({ guid: 1 })],
        ['starter-formation', (s) => (s.combat.npcDuel = { map_id: 1 })],
        ['level', (s) => s.player.basic_info.lv++],
    ]) {
        const seen = sources(change)
        assert(seen.includes(source), source + ' missed: ' + seen)
    }
})

test('journey revisions accept a save without a home', () => {
    for (const home of [null, undefined]) {
        const state = { ...player(), home, world: { map_id: 1, points: [] }, pets: [] }
        state.player.group_mgrs = []
        observeJourney(tables, state, undefined, now)
        notifyJourney({ tables, state, now, push() {}, pushBefore() {} }, 'CSProtoPing')
        assert(state.journey)
    }
})
