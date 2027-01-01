import test from 'node:test'
import assert from 'node:assert/strict'
import policy from '../configs/world-refresh-lock-policy.json' with { type: 'json' }
import { ErrorCode } from '../src/error-codes.js'
import { weeklyRareDue } from '../src/world-weekly-rare-kibo.js'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

const monday = Date.UTC(2026, 11, 28, 4) / 1000
function harness(t, map_id = 100) {
    const f = petModelFixture('refresh-lock')
    let now = monday
    f.game.clock = () => now
    t.after(() => f.store.close())
    f.edit = (fn) => f.store.transact(f.session.id, 0, fn)
    f.advance = (seconds) => (now += seconds)
    f.objects = (packets) =>
        packets
            .filter((p) => p.id === 9103)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(9103).rsp, p.payload).map_info?.objs ?? [])
    f.lock = (obj_id, map = map_id) => f.call('LockWorldObjReq', { map_id: map, obj_id })
    f.unlock = (obj_id) => f.call('UnLockWorldObjReq', { map_id, obj_id })
    f.enter = () => {
        f.call('EnterWorldMap', { map_id, point_id: map_id === 100 ? 10045 : 10101 })
        f.call('MapLoadFinish')
    }
    f.tick = () => f.game.tick(f.session.id, f.session) ?? []
    f.edit((s) => qualifyCurrentCombatWorld(f.tables, s))
    f.enter()
    return f
}

test('a locked habitat keeps its group past the time change and catches up on release', (t) => {
    const f = harness(t, 101),
        habitat = (id) => f.state().worldObjects['101:' + id].claims.random_habitat
    const weather = (value) => f.objects(f.call('DayWeatherSync', { weather: value }))
    weather(1)
    const before = f.state().worldObjects
    weather(16)
    const changed = Object.entries(f.state().worldObjects)
        .filter(
            ([key, row]) =>
                before[key]?.claims?.random_habitat &&
                row.claims.random_habitat.generation > before[key].claims.random_habitat.generation,
        )
        .map(([, row]) => row.obj_id)
    assert(changed.length > 1)
    weather(1)
    const [id, other] = changed,
        kept = habitat(id),
        free = habitat(other)
    const revision = f.store.load(f.session.id).revision
    assert.deepEqual(
        f.lock(id, 101).map((p) => p.id),
        [9301],
    )
    assert.throws(() => f.lock(id, 100), { code: ErrorCode.InvalidArgument })
    assert.equal(f.store.load(f.session.id).revision, revision)
    assert(!weather(16).some((row) => row.obj_id === id))
    assert.deepEqual(habitat(id), kept)
    assert(habitat(other).generation > free.generation)
    assert(f.objects(f.unlock(id)).some((row) => row.obj_id === id))
    assert.equal(habitat(id).generation, kept.generation + 1)
    assert.deepEqual(
        f.unlock(id).map((p) => p.id),
        [9302],
    )
    // Entering a scene starts without locks, like the client.
    f.lock(id, 101)
    f.enter()
    assert.equal(f.session.refreshLocks.ids.size, 0)
})

test('a locked weekly rare kibo stays into the next cycle until it is released', (t) => {
    const f = harness(t),
        rare = () => f.state().worldObjects['100:200940'],
        cycle = () => rare().claims.weekly_rare_kibo?.cycle ?? Object.values(rare().claims)[0].cycle
    const first = cycle()
    assert.equal(rare().active, true)
    f.lock(200940)
    f.advance(4 * 86400)
    assert.equal(weeklyRareDue(f.tables, f.state(), f.game.clock(), f.session.refreshLocks), false)
    f.tick()
    assert.equal(cycle(), first)
    f.unlock(200940)
    f.tick()
    assert(cycle() > first)
})

test('held eggs outlive their round without raising the number on the map', (t) => {
    const f = harness(t)
    t.after(() => (policy.holdEggs = false))
    const eggs = () =>
        Object.values(f.state().worldObjects).filter(
            (row) => row.active && !row.complete && row.expand_data?.dynamic_obj?.refresh_id === 1501,
        )
    const rotate = () => {
        f.advance(Number(f.state().worldDailyCollectionClock.eggRounds[1501]) - f.game.clock() + 1)
        f.tick()
    }
    const count = eggs().length
    let [egg] = eggs()
    f.lock(egg.obj_id)
    rotate()
    assert(!eggs().some((row) => row.obj_id === egg.obj_id))

    policy.holdEggs = true
    ;[egg] = eggs()
    const old = new Set(eggs().map((row) => row.obj_id))
    f.lock(egg.obj_id)
    rotate()
    assert.deepEqual(
        eggs()
            .map((row) => row.obj_id)
            .filter((id) => old.has(id)),
        [egg.obj_id],
    )
    assert.equal(eggs().length, count)
    const sent = f.objects(f.unlock(egg.obj_id))
    assert.deepEqual(
        sent.map((row) => [row.obj_id === egg.obj_id, row.active]),
        [
            [true, false],
            [false, true],
        ],
    )
    assert.equal(eggs().length, count)
    assert(!eggs().some((row) => row.obj_id === egg.obj_id))
})
