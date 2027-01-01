import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, tables } from './ecology-progress-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { registerEcology, stableEcology } from '../src/handlers/ecology.js'

test('9193 caches only immutable map membership and checks current receipts on each poll', () => {
    const rows = tables.get('world_eep').filter((r) => r.worldMapID === 100)
    const row = rows.find((r) => r.id === 100002)
    const source = { get: (name) => (name === 'world_eep' ? rows : tables.get(name)) }
    registerEcology(() => {}, source)
    const id = row.id
    const dict = Object.fromEntries(
        rows.map((r) => [r.id, Object.freeze({ id: r.id, status: Number(r.id === id), template_id: 1001 })]),
    )
    let reads = 0
    const events = new Proxy(Object.freeze(dict), {
        get(target, key) {
            reads++
            return target[key]
        },
    })
    const visible = Object.freeze(rows.map((r) => r.id))
    const ecology = { visible, events, next_group_at: 500000 }
    const state = { world: { map_id: 100 }, ecology }
    const poll = (now) => stableEcology(source, state, now)
    assert.equal(poll(100), true)
    ecology.progress = { [id]: { claimed: true, template_id: 1001, claimed_at: 100 } }
    reads = 0
    assert.equal(poll(100 + row.cd - 1), true)
    assert.equal(reads, 1)
    assert.equal(poll(100 + row.cd), false)
    ecology.visible = Object.freeze(visible.slice().reverse())
    assert.equal(poll(100), false)
    ecology.visible = visible
    ecology.events = { ...dict, [id]: { ...dict[id], status: 0 } }
    assert.equal(poll(100 + row.cd), true)
    ecology.events[id].status = 1
    assert.equal(poll(100 + row.cd), false)
})

const snapshots = (packets) => packets.filter((p) => p.id === 9190).map((p) => p.data)
function finish(f, id) {
    const template = tables.find('world_eep_template', f.state().ecology.events[id].template_id)
    for (let i = 1; i <= template.stepMax; i++) f.step(id, i)
    f.step(id, template.stepMax)
}
function claim(f, id) {
    return f.call('WorldEcologyGetReward', { id }).find((p) => p.id === 9192).data.rewards
}

test('9194 locks only the active generation, holds a due receipt and releases without saving session locks', () => {
    const f = fixture(),
        id = 100031,
        row = tables.find('world_eep', id)
    const enter = () => f.call('EnterWorldMap', { map_id: row.worldMapID })
    const scopeOf = (packets) => packets.find((p) => p.id === 9103).data.ecology_lock_scope_id
    const request = (scope_id, is_lock, points) =>
        f.call('WorldEcologyLockSync', { scope_id, is_lock, points }).find((p) => p.id === 9194).data
    try {
        f.edit((s) => {
            s.world.map_id = row.worldMapID
        })
        f.reload()
        const entry = enter(),
            scope = scopeOf(entry),
            [initial] = snapshots(entry)
        assert(BigInt(scope) > 0n)
        assert.equal(initial.full, true)
        const generation = initial.event_data.find((e) => e.id === id).generation
        const point = { id, generation }
        assert.ok(generation > 0)
        f.store.flushPending()
        const writes = () => f.store.db.prepare('SELECT total_changes() AS n').get().n
        const before = writes()
        assert.deepEqual(request('0', true, [point]), { success_points: [], is_lock: true })
        const accepted = request(scope, true, [
            { id, generation: generation + 1 },
            point,
            point,
            { id: 996003, generation },
        ])
        assert.deepEqual(accepted, { success_points: [point], is_lock: true })
        assert.deepEqual(request(scope, true, [point]), accepted)
        assert.equal(writes(), before)
        finish(f, id)
        assert.deepEqual(claim(f, id), [])
        f.setTime(f.now + row.cd)
        assert.deepEqual(snapshots(f.reset()), [])
        const encode = f.p.encode
        f.p.encode = function (name, ...args) {
            if (name === f.p.byId.get(9194).rsp) throw Error('lock encode failed')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => request(scope, false, [point]), /lock encode failed/)
        } finally {
            f.p.encode = encode
        }
        assert.deepEqual(snapshots(f.reset()), [])
        assert.deepEqual(request(scope, false, [point]), { success_points: [point], is_lock: false })
        assert.equal(f.state().ecology.events[id].generation, generation)
        const [del, add] = snapshots(f.reset())
        assert.deepEqual(del.del_event, [id])
        assert.equal(add.full, undefined)
        assert.equal(add.event_data[0].generation, generation + 1)
        assert.deepEqual(request(scope, true, [point]).success_points, [])
        const next = { id, generation: generation + 1 }
        assert.deepEqual(request(scope, true, [next]).success_points, [next])
        const fresh = scopeOf(enter())
        assert.notEqual(fresh, scope)
        assert.deepEqual(request(scope, true, [next]).success_points, [])
        assert.equal(f.state().ecology.progress[id].claim_count, 1)
    } finally {
        f.close()
    }
})

test('ecology login supplies the current group before 5001, quiet polls only ACK and due polls replace exactly one paid event', () => {
    const f = fixture(),
        id = 100031,
        row = tables.find('world_eep', id)
    try {
        f.edit((s) => {
            s.world.map_id = row.worldMapID
        })
        const login = f.reload()
        assert(
            login.findIndex((p) => p.id === 9190) >= 0 &&
                login.findIndex((p) => p.id === 9190) < login.findIndex((p) => p.id === 5001),
        )
        const [initial] = snapshots(login),
            group = initial.group_data[0]
        assert.equal(group.map_id, row.worldMapID)
        assert.equal(group.group_id, row.group)
        assert.deepEqual(
            group.id_list,
            initial.event_data.map((e) => e.id),
        )
        assert.equal(initial.event_data.find((e) => e.id === id).timestamp, 0)
        assert.equal(f.state().ecology.events[id].template_id, 3004)
        const entry = f.call('EnterWorldMap', { map_id: row.worldMapID })
        assert(
            entry.findIndex((p) => p.id === 9103) >= 0 &&
                entry.findIndex((p) => p.id === 9190) > entry.findIndex((p) => p.id === 9103),
        )
        assert.deepEqual(snapshots(entry), [initial])
        finish(f, id)
        f.setTime(f.now + row.cd)
        assert.deepEqual(snapshots(f.reset()), [])
        assert.equal(f.state().ecology.progress[id].ready, true)
        assert.deepEqual(claim(f, id), [])
        f.setTime(f.now + row.cd - 1)
        f.store.flushPending()
        const changes = () => f.store.db.prepare('SELECT total_changes() AS n').get().n
        const before = changes()
        for (let n = 0; n < 2; n++)
            assert.deepEqual(
                f.reset().map((p) => p.id),
                [9193],
            )
        assert.equal(changes(), before)
        f.setTime(f.now + 1)
        f.game.rng = (n) => n - 1
        const paid = f.state().ecology,
            encode = f.p.encode
        f.p.encode = function (name, data, ...args) {
            if (name === f.p.byId.get(9190).rsp && data.event_data?.length) throw Error('ecology reopen codec rollback')
            return encode.call(this, name, data, ...args)
        }
        try {
            assert.throws(() => f.reset(), /ecology reopen codec rollback/)
        } finally {
            f.p.encode = encode
        }
        assert.deepEqual(f.state().ecology, paid)
        const [remove, add] = snapshots(f.reset())
        assert.deepEqual(remove.del_event, [id])
        assert.deepEqual(
            add.event_data.map((e) => [e.id, e.template_id, e.status, e.step]),
            [[id, 3005, 0, 0]],
        )
        assert.deepEqual(claim(f, id), [])
        assert.equal(f.state().ecology.progress[id].claim_count, 1)
        assert.deepEqual(snapshots(f.reset()), [])
    } finally {
        f.close()
    }
})

test('9191 and 9192 reject an earlier generation without cancelling or claiming the current event', () => {
    const f = fixture(),
        id = 996003
    try {
        f.reset()
        f.edit((s) => {
            delete s.ecology.events[id].generation
        })
        const step = (generation, step) => f.call('WorldEcologyStep', { id, generation, step })
        const take = (generation) =>
            f.call('WorldEcologyGetReward', { id, generation }).find((p) => p.id === 9192).data.rewards
        step(0, 1)
        finish(f, id)
        assert.equal(take(0).length, 1)
        const row = tables.find('world_eep', id)
        f.setTime(f.now + row.cd)
        f.reset()
        const generation = f.state().ecology.events[id].generation
        assert.equal(generation, 1)
        step(generation, 1)
        const running = f.state().ecology
        assert.throws(() => step(0, 0), { code: ErrorCode.WorldInvalidEcology })
        assert.throws(() => step(0, 2), { code: ErrorCode.WorldInvalidEcology })
        assert.deepEqual(f.state().ecology, running)
        finish(f, id)
        const ready = f.state()
        assert.throws(() => take(0), { code: ErrorCode.WorldInvalidEcology })
        assert.deepEqual(f.state().player, ready.player)
        assert.deepEqual(f.state().ecology, ready.ecology)
        assert.equal(take(generation).length, 1)
        assert.deepEqual(take(generation), [])
        assert.equal(f.state().ecology.progress[id].claim_count, 2)
    } finally {
        f.close()
    }
})
test('ecology legacy receipt counts once, cancelled attempts do not count, table limit survives refresh', () => {
    const f = fixture(),
        id = 996003,
        row = tables.find('world_eep', id)
    try {
        f.reset()
        f.step(id, 1)
        f.step(id, 0)
        finish(f, id)
        assert.equal(claim(f, id).length, 1)
        f.edit((s) => {
            delete s.ecology.progress[id].claim_count
        })
        for (let n = 2; n <= row.repeatLimit; n++) {
            f.setTime(f.now + row.cd)
            f.reset()
            assert.equal(f.state().ecology.events[id].status, 0)
            finish(f, id)
            assert.equal(claim(f, id).length, 1)
            assert.deepEqual(claim(f, id), [])
            assert.equal(f.state().ecology.progress[id].claim_count, n)
        }
        f.setTime(f.now + row.cd)
        f.reset()
        assert.equal(f.state().ecology.events[id].status, 1)
        assert.deepEqual(claim(f, id), [])
    } finally {
        f.close()
    }
})
