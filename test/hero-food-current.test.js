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
import { addItems } from '../src/inventory.js'
import { compileHeroFoodDefinition, hasActiveHeroFood, heroFoodDue, settleHeroFood } from '../src/hero-food.js'
import { queryDraft } from '../src/query-draft.js'
import { freezeData } from '../src/plain-data.js'
import { createHash } from 'node:crypto'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedRow } from './helpers/committed-player.js'
import { petModelFixture } from './pet-model-fixture.js'
import { registerPersonalBuffSource } from '../src/medicine-state.js'

test('empty 9131 clears world state on login and full solo entry without clearing live personal effects', () => {
    const f = petModelFixture('world-buff-empty')
    const resets = (packets) =>
        packets
            .filter((p) => p.id === 9131)
            .map((p) => f.protocol.decode('CSWordBuffSync', p.payload))
            .filter((p) => p.forece_refresh)
    try {
        const initial = resets(f.entryPackets)
        assert.equal(initial.length, 1)
        assert.deepEqual(initial[0].update_buffs, [])
        assert(!initial[0].del_buffs?.length)
        const enter = () => f.call('EnterWorldMap', { map_id: f.state().world.map_id, point_id: 0 })
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, data, ...args) {
                if (type === f.protocol.byId.get(9131).rsp && data.forece_refresh)
                    throw Error('empty-world-buff-encode')
                return encode.call(this, type, data, ...args)
            }
            assert.throws(enter, /empty-world-buff-encode/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const frames = enter()
        assert.equal(resets(frames).length, 1)
        const entry = frames.findIndex(
            (p) => p.id === 9103 && f.protocol.decode('WorldMapNotify', p.payload).cmd === 256,
        )
        assert(entry >= 0 && entry < frames.findIndex((p) => p.id === 9131))
        assert(!resets(f.call('WorldTimeSync', { world_time: 1201 })).length)
        f.store.transact(f.session.id, 0, (s) =>
            registerPersonalBuffSource(
                s,
                f.tables,
                { guid: 111111, buff_id: 9401, target_id: s.player.heros_info.heros[0].guid },
                'existing',
            ),
        )
        assert.equal(resets(enter()).length, 0)
    } finally {
        f.store.close()
    }
})

test('expired food identities stay borrowed and only immutable validation is reused, not the current clock', () => {
    const key = 'food-observe-active',
        now = 1800000000
    const source = {
        guid: 11,
        itemId: 306000,
        buffId: 9401,
        element: 600902810,
        group: 14000,
        acceptedAt: now - 300,
        duration: 300,
        remaining: 0,
        status: 'expired',
    }
    const clock = { at: now, paused: false, online: true, session: createHash('sha256').update(key).digest('hex') }
    let reads = 0
    const issued = new Proxy(Object.freeze({ 11: Object.freeze(source) }), {
        ownKeys(rows) {
            reads++
            return Reflect.ownKeys(rows)
        },
    })
    const base = {
        heroFood: Object.freeze({ version: 1, active: Object.freeze({}), clock: Object.freeze(clock), issued }),
    }
    const draft = queryDraft(base)
    assert.equal(hasActiveHeroFood(draft.state), false)
    const initial = reads
    assert(initial > 0)
    assert.equal(heroFoodDue(draft.state, now + 10, key), false)
    assert.equal(settleHeroFood({ state: draft.state, now: now + 10, combatSessionId: key }), false)
    assert(draft.borrowed('heroFood'))
    assert.equal(reads, initial)
    const active = freezeData({
        heroFood: {
            version: 1,
            clock,
            active: { 14000: 11 },
            issued: { 11: { ...source, acceptedAt: now - 298, remaining: 2, status: 'active' } },
        },
    })
    assert(hasActiveHeroFood(active))
    assert(!heroFoodDue(active, now + 1, key))
    assert(heroFoodDue(active, now + 2, key))
    const changed = structuredClone(active)
    assert(hasActiveHeroFood(changed))
    changed.heroFood.issued[11].remaining = 301
    assert.throws(() => heroFoodDue(changed, now + 2, key), { code: ErrorCode.GameConfig })
})
test('current hero food6030 commits global9131 with local replacement, accepted pause, offline recovery and real expiry', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hero-food-current-')),
        file = path.join(dir, 'test.sqlite'),
        openId = 'hero-food-current-20261203',
        supported = tables
            .get('common_item')
            .filter((row) => row.type === 355 && row.useType === 8)
            .map((row) => compileHeroFoodDefinition(tables, row.id)),
        a = supported.find((row) => row.item.id === 306000),
        b = supported.find((row) => row.buff.group === a.buff.group && row.buff.id !== a.buff.id),
        other = supported.find((row) => row.buff.group !== a.buff.group)
    assert.equal(supported.length, 253, 'compile current models; this is not253 gameplay scenarios')
    assert.equal(new Set(supported.map((row) => row.buff.id)).size, 220)
    assert(a && b && other)
    let now = 1800000000,
        store = new Store(file),
        game = new Game(protocol, store, tables, { clock: () => now }),
        session = {},
        seq = 1
    const frame = (name, value = {}) => {
            const row = protocol.byName.get('CSProto' + name)
            return { id: row.id, seq: seq++, payload: row.req ? protocol.encode(row.req, value) : Buffer.alloc(0) }
        },
        call = (name, value) => game.dispatch(session, frame(name, value)),
        state = () => store.load(session.id).state,
        foods = () => state().heroFood,
        row = (group) => foods().issued[foods().active[group]],
        use = (item) => call('UseItem', { itemid: item.item.id, num: 1, args: ['0', '0'] }),
        buffs = (packets) =>
            packets.filter((p) => p.id === 9131).map((p) => protocol.decode('CSWordBuffSync', p.payload)),
        stock = (id) =>
            state()
                .player.sbag_infos.items.filter((r) => r.itemid === id)
                .reduce((n, r) => n + r.itemnum, 0),
        snapshot = () => ({
            loaded: store.load(session.id),
            sql: savedRow(store, session.id),
            sequences: store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
        })
    try {
        call('EnterGame', { open_id: openId })
        store.transact(session.id, 0, (s) =>
            addItems(
                s,
                [a, b, other].map((r) => ({ itemid: r.item.id, itemnum: 8 })),
            ),
        )
        call('GamePause', { operate: true, game_time: String(now * 1000) })
        const before = snapshot(),
            encode = protocol.encode.bind(protocol)
        let fault = 0
        protocol.encode = (name, value) => {
            if (name === protocol.byId.get(9131).rsp && ++fault === 1) throw Error('hero-food first9131 codec')
            return encode(name, value)
        }
        try {
            assert.throws(() => use(a), /hero-food first9131 codec/)
        } finally {
            protocol.encode = encode
        }
        assert.equal(fault, 1)
        assert.deepEqual(snapshot(), before, 'first9131 failure rolls back inventory, ledger and SQL allocator')
        const request = frame('UseItem', { itemid: a.item.id, num: 1, args: ['0', '0'] }),
            cache = new ReplayWindow()
        let firstPackets
        const send = () => {
            const old = cache.find(request)
            if (old) return old
            firstPackets = game.dispatch(session, request)
            const wire = firstPackets.map((p) => encodeFrame(p, p.payload))
            cache.save(request, wire)
            return wire
        }
        const firstWire = send(),
            initial = row(a.buff.group),
            first = buffs(firstPackets)[0].update_buffs[0]
        assert.deepEqual(send(), firstWire)
        assert.equal(stock(a.item.id), 7, 'transport replay is not another successful meal')
        assert.equal(first.target_id, '0')
        assert.equal(first.last_time, a.buff.duration, 'current Lua consumes remaining seconds, not an epoch deadline')
        assert(!tables.find('world_buff', first.guid), 'opaque GUID avoids current configuration-key cross-deletes')
        assert.equal(initial.remaining, a.buff.duration)
        assert.equal(foods().clock.paused, true, 'first meal inherits an already accepted session pause')
        now += 1
        call('GamePause', { operate: false, game_time: String(now * 1000) })
        now += 10
        call('GamePause', { operate: true, game_time: String(now * 1000) })
        assert.equal(row(a.buff.group).remaining, a.buff.duration - 10)
        now += 100
        game.tick(session.id, session)
        assert.equal(row(a.buff.group).remaining, a.buff.duration - 10)
        const replaced = buffs(use(b)),
            replacement = row(a.buff.group)
        assert(
            replaced.findIndex((r) => r.del_buffs?.includes(first.guid)) <
                replaced.findIndex((r) => r.update_buffs?.some((r) => r.guid === replacement.guid)),
        )
        assert.equal(replacement.remaining, b.buff.duration)
        assert.equal(foods().issued[first.guid].status, 'replaced')
        use(other)
        assert.equal(Object.keys(foods().active).length, 2, 'different groups coexist')
        const prior = row(a.buff.group).guid
        const repeated = buffs(use(b))
        assert.notEqual(row(a.buff.group).guid, prior, 'new successful lifecycle has a fresh historical identity')
        assert.equal(row(a.buff.group).remaining, b.buff.duration)
        assert(repeated.some((r) => r.del_buffs?.includes(prior)))
        assert.equal(foods().clock.paused, true, 'new meals inherit the accepted pause')
        const invalid = snapshot()
        assert.throws(
            () => call('UseItem', { itemid: a.item.id, num: 2, args: ['0', '0'] }),
            (e) => e.code === ErrorCode.UseItemArgFail,
        )
        assert.deepEqual(snapshot(), invalid)
        // A borrowed deferred checkpoint must not be changed by a failed
        // replacement. The ordinary request and new ledger branches are COW.
        store.transact(session.id, 0, () => {}, { defer: true, fork: (base) => ({ ...base }) })
        const pending = store.pending.get(session.id),
            pendingCopy = structuredClone(pending.state),
            baseline = snapshot()
        fault = 0
        protocol.encode = (name, value) => {
            if (name === protocol.byId.get(9131).rsp && ++fault === 1) throw Error('hero-food replacement9131 codec')
            return encode(name, value)
        }
        try {
            assert.throws(() => use(a), /hero-food replacement9131 codec/)
        } finally {
            protocol.encode = encode
        }
        assert.strictEqual(store.pending.get(session.id), pending)
        assert.deepEqual(pending.state, pendingCopy)
        assert.deepEqual(snapshot(), baseline)
        now += 50
        call('GamePause', { operate: false, game_time: String(now * 1000) })
        now += 7
        game.tick(session.id, session)
        assert.equal(row(a.buff.group).remaining, b.buff.duration - 7)
        now += 3
        game.closeFoodSession(session)
        const left = structuredClone(foods())
        assert.equal(left.clock.online, false)
        store.close()
        now += 3600
        store = new Store(file)
        game = new Game(protocol, store, tables, { clock: () => now })
        session = {}
        const login = buffs(call('EnterGame', { open_id: openId })),
            after = foods()
        assert.equal(
            row(a.buff.group).remaining,
            left.issued[left.active[a.buff.group]].remaining,
            'offline hour does not consume duration',
        )
        assert.equal(after.clock.paused, false)
        assert(
            !login.some((p) => p.forece_refresh),
            'live food uses explicit replay without clearing unrelated effects',
        )
        assert.equal(after.clock.online, true)
        const activeIds = Object.values(after.active),
            deletion = login.findIndex((r) => activeIds.some((id) => r.del_buffs?.includes(id))),
            addition = login.findIndex((r) => r.update_buffs?.some((r) => activeIds.includes(r.guid)))
        assert(deletion >= 0 && deletion < addition, 'reconnect clears old lifecycle frames before replay')
        assert.equal(
            login.flatMap((r) => r.update_buffs ?? []).find((r) => r.guid === row(a.buff.group).guid).last_time,
            row(a.buff.group).remaining,
        )
        now += Math.max(...activeIds.map((id) => after.issued[id].remaining)) + 1
        const expired = buffs(game.tick(session.id, session)).flatMap((r) => r.del_buffs ?? [])
        assert(activeIds.every((id) => expired.includes(id)))
        assert.deepEqual(foods().active, {})
        assert(activeIds.every((id) => foods().issued[id].status === 'expired'))
        assert(Object.keys(foods().issued).length >= 4, 'closed identities remain reserved')
        const persisted = JSON.parse(savedRow(store, session.id).state)
        assert.deepEqual(persisted.heroFood, foods())
    } finally {
        store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
