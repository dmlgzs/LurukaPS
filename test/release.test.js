import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { releaseLedger } from '../src/release-ledger.js'
import { registerRelease } from '../src/handlers/release.js'
import { ErrorCode } from '../src/error-codes.js'
import { committedPlayer } from './helpers/committed-player.js'
const c = configuration(),
    t = new Tables(c.tables),
    p = new Protocol(c.base)
function setup(layoutVersion, syncOptimization) {
    let now = 1800000000
    const store = new Store(':memory:', { layoutVersion }),
        game = new Game(p, store, t, { clock: () => now, syncOptimization }),
        session = {}
    let seq = 1
    const call = (name, r) => {
        const e = p.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, pushSeq: 0, payload: p.encode(e.req, r) })
    }
    call('EnterGame', { open_id: 'release' })
    if (layoutVersion === 5) store.setOnline(session.id, true, session.token)
    return {
        store,
        session,
        call,
        advance: (n) => {
            now += n
        },
    }
}
test('6512 and 6513 only sync changed assets even without packet deduplication', (ctx) => {
    const { store, session, call } = setup(5, false)
    ctx.after(() => store.close())
    const [pet, egg] = store.transact(session.id, 0, (s) => {
        const rewards = grantRewards(t, s, [
            { itemtype: 5, itemid: 500001, itemnum: 1 },
            { itemtype: 14, itemid: 40003007, itemnum: 1 },
        ])
        s.pets.find((row) => row.guid === rewards[0].guid).is_lock = false
        return [rewards[0].guid, s.petEggs[0].guid]
    })
    const out = call('DelPet', { pet_list: [pet] })
    const ack = out.findIndex((row) => row.id === 6512)
    const sync = out.findIndex((row) => row.id === 5008)
    assert(sync >= 0 && sync < ack)
    const delta = p.decode(p.byId.get(5008).rsp, out[sync].payload)
    assert(delta.sbag_infos.items.some((row) => row.itemid === 402000 && row.itemnum > 0))
    assert.equal(delta.heros_info, undefined)
    assert(!out.slice(ack + 1).some((row) => row.id === 5008))
    assert.deepEqual(p.decode('SCPetInfoSync', out.find((row) => row.id === 6517).payload).pet_infos.guid, [pet])
    const discarded = call('DelEgg', { egg_list: [egg] })
    assert(!discarded.some((row) => row.id === 5008))
    assert.deepEqual(p.decode('SCPetEggInfoSync', discarded.find((row) => row.id === 6518).payload).egg_infos.guid, [
        egg,
    ])
    assert.deepEqual(p.decode('Rewards', discarded.find((row) => row.id === 6513).payload).rewards, [])
})
test('pet release returns configured experience materials and deletion precedes response', () => {
    const { store, session, call } = setup()
    try {
        const id = store.load(session.id).state.pets[0].guid
        call('PetLock', { guid: id, lock_operate: false })
        store.transact(session.id, 0, (s) => {
            s.pets[0].lv = 6
            s.pets[0].exp = 25
        })
        const packets = call('DelPet', { pet_list: [id] })
        const reply = p.decode('Rewards', packets.find((x) => x.id === 6512).payload)
        assert.deepEqual(
            reply.rewards.map((r) => [r.itemid, r.itemnum]),
            [[402000, 1]],
        )
        assert(packets.findIndex((x) => x.id === 6517) < packets.findIndex((x) => x.id === 6512))
        const sync = p.decode('SCPetInfoSync', packets.find((x) => x.id === 6517).payload)
        assert.deepEqual(sync.pet_infos.guid, [id])
        assert.equal(sync.free_reward_num, 0)
        assert(!store.load(session.id).state.pets.some((p) => p.guid === id))
        const before = store.load(session.id)
        assert.throws(() => call('DelPet', { pet_list: [id] }))
        assert.deepEqual(store.load(session.id), before)
    } finally {
        store.close()
    }
})
test('6512 pays current color and star-color rewards even after daily XP runs out, atomically and once', () => {
    const { store, session, call } = setup(5)
    const encode = p.encode
    const sand = (player) => BigInt(player.attr_infos.attrs.find((row) => row.attr_id === 150)?.attr_val ?? 0)
    try {
        const ids = store.transact(session.id, 0, (s) => {
            const rows = grantRewards(t, s, [{ itemtype: 5, itemid: 500002, itemnum: 4 }]).slice(0, 3)
            const colors = [
                { color: 1, special: 3 },
                { colorful: t.get('pet_color')[0].starcolorId, special: 4 },
                { special: 2 },
            ]
            rows.forEach((row, i) =>
                Object.assign(
                    s.pets.find((pet) => pet.guid === row.guid),
                    colors[i],
                    { is_lock: false },
                ),
            )
            s.releaseLedgers = { pet: { ...releaseLedger(s, 'pet', 1800000000), count: 30 } }
            return rows.map((row) => row.guid)
        })
        const before = store.load(session.id)
        const release = () => call('DelPet', { pet_list: ids })
        p.encode = function (type, data, ...rest) {
            if (type === this.byId.get(6512).rsp && data.rewards?.some((row) => row.itemid === 150))
                throw Error('release-ack-failure')
            return encode.call(this, type, data, ...rest)
        }
        assert.throws(release, /release-ack-failure/)
        p.encode = encode
        assert.deepEqual(store.load(session.id), before)
        const packets = release()
        const delta = p.decode('SCPetInfoSync', packets.find((row) => row.id === 6517).payload)
        assert.deepEqual(delta.pet_infos.guid, ids)
        assert.deepEqual(delta.pet_infos.pets, [])
        assert.equal(delta.free_reward_num, 30)
        const reply = p.decode('Rewards', packets.find((row) => row.id === 6512).payload)
        assert.deepEqual(
            reply.rewards.map((row) => [row.itemtype, row.itemid, row.itemnum]),
            [[10, 150, 400]],
        )
        const after = store.load(session.id)
        assert.equal(after.state.pets.length, before.state.pets.length - ids.length)
        assert.equal(sand(after.state.player) - sand(before.state.player), 400n)
        assert.equal(after.state.releaseLedgers.pet.count, 30)
        const attrs = packets
            .filter((row) => row.id === 5008)
            .flatMap((row) => p.decode(p.byId.get(5008).rsp, row.payload).attr_infos?.attrs ?? [])
        assert.equal(BigInt(attrs.find((row) => row.attr_id === 150).attr_val), sand(after.state.player))
        assert(!after.state.pets.some((pet) => ids.includes(pet.guid)))
        assert.throws(release, { code: ErrorCode.PetNotExist })
        assert.deepEqual(store.load(session.id), after)
    } finally {
        p.encode = encode
        store.close()
    }
})

test('daily bonus caps at 30 eligible releases and resets on a new server day', () => {
    const { store, session, call, advance } = setup()
    try {
        const make = (count) =>
            store.transact(session.id, 0, (s) => {
                const rewards = grantRewards(t, s, [{ itemtype: 5, itemid: 500001, itemnum: count }])
                for (const r of rewards) s.pets.find((p) => p.guid === r.guid).is_lock = false
                return rewards.map((r) => r.guid)
            })
        const ids = make(31)
        call('DelPet', { pet_list: ids })
        let s = store.load(session.id).state
        assert.equal(s.releaseLedgers.pet.count, 30)
        assert.equal(s.player.sbag_infos.items.find((i) => i.itemid === 402000).itemnum, 30)
        call('DelPet', { pet_list: make(1) })
        assert.equal(store.load(session.id).state.player.sbag_infos.items.find((i) => i.itemid === 402000).itemnum, 30)
        advance(86400)
        call('DelPet', { pet_list: make(1) })
        s = store.load(session.id).state
        assert.equal(s.releaseLedgers.pet.count, 1)
        assert.equal(s.player.sbag_infos.items.find((i) => i.itemid === 402000).itemnum, 31)
    } finally {
        store.close()
    }
})
test('locked, equipped, mounted, stationed and duplicate pet selections are atomic failures', () => {
    const { store, session, call } = setup()
    try {
        const id = store.load(session.id).state.pets[0].guid
        let before = store.load(session.id)
        assert.throws(() => call('DelPet', { pet_list: [id] }), /locked/)
        assert.deepEqual(store.load(session.id), before)
        call('PetLock', { guid: id, lock_operate: false })
        for (const values of [{ hero_id: '123' }, { roulette_pos: 1 }, { work_status: 2 }, { can_not_release: true }]) {
            store.transact(session.id, 0, (s) =>
                Object.assign(
                    s.pets[0],
                    { hero_id: '0', roulette_pos: 0, work_status: 0, can_not_release: false },
                    values,
                ),
            )
            before = store.load(session.id)
            assert.throws(() => call('DelPet', { pet_list: [id] }))
            assert.deepEqual(store.load(session.id), before)
        }
        before = store.load(session.id)
        assert.throws(() => call('DelPet', { pet_list: [id, id] }))
        assert.deepEqual(store.load(session.id), before)
    } finally {
        store.close()
    }
})
test('6512 and 6513 enforce separate configured batch sizes before issuing refunds', () => {
    const { store, session, call } = setup(5)
    try {
        const before = store.load(session.id)
        const cap = (title) => Number(t.get('game').find((row) => row.title === title).value)
        const pets = Array.from({ length: cap('PET_FREE_MAXNUMBER') + 1 }, (_, i) => String(i + 1))
        const eggs = Array.from({ length: cap('PETEGG_FREE_MAXNUMBER') + 1 }, (_, i) => i + 1)
        assert.throws(() => call('DelPet', { pet_list: pets }), { code: ErrorCode.DelPetNumMax })
        assert.throws(() => call('DelEgg', { egg_list: eggs }), { code: ErrorCode.DelEggNumMax })
        assert.throws(() => call('DelPet', { pet_list: pets.slice(1) }), { code: ErrorCode.PetNotExist })
        assert.throws(() => call('DelEgg', { egg_list: eggs.slice(1) }), { code: ErrorCode.EggNotExist })
        assert.deepEqual(store.load(session.id), before)
    } finally {
        store.close()
    }
})

test('6513 protects a whole batch when only a building still references the egg', () => {
    let release
    registerRelease((name, handler) => {
        if (name === 'DelEgg') release = handler
    }, t)
    const state = {
        petEggs: [{ guid: 21 }, { guid: 22 }, { guid: 23 }],
        home: {
            builds: [{ hatch: { hatch_infos: [{ egg_guid: 22 }] } }, { batch_hatch: { slots: [{ egg_guid: 23 }] } }],
        },
    }
    const before = structuredClone(state)
    for (const guid of [22, 23]) {
        assert.throws(() => release({ state, now: 1800000000 }, { egg_list: [21, guid] }), {
            code: ErrorCode.EggInHatch,
        })
        assert.deepEqual(state, before)
    }
})
test('egg release gives no configured bonus and refuses active or locked eggs', () => {
    const { store, session, call } = setup(5),
        encode = p.encode
    try {
        store.transact(session.id, 0, (s) => {
            grantRewards(t, s, [{ itemtype: 14, itemid: 40003007, itemnum: 2 }])
            // Imported/trusted locked-egg checkpoint. The current client has
            // no verified replacement sender for the old PetEggLock request.
            s.petEggs[0].lock_state = true
        })
        store.flushPending()
        const [locked, idle] = store.load(session.id).state.petEggs.map((egg) => egg.guid)
        let before = store.load(session.id),
            sqlBefore = committedPlayer(store, session.id)
        assert.throws(
            () => call('DelEgg', { egg_list: [idle, locked] }),
            (error) => error.code === ErrorCode.EggIsLock,
        )
        assert.deepEqual(store.load(session.id), before)
        assert.deepEqual(committedPlayer(store, session.id), sqlBefore)
        assert.throws(
            () => call('DelEgg', { egg_list: [Math.max(locked, idle) + 1] }),
            (error) => error.code === ErrorCode.EggNotExist,
        )
        assert.deepEqual(store.load(session.id), before)
        assert.deepEqual(committedPlayer(store, session.id), sqlBefore)
        store.transact(session.id, 0, (s) => {
            const egg = s.petEggs.find((row) => row.guid === locked)
            egg.lock_state = false
            egg.hatch_build_guid = 99
        })
        store.flushPending()
        before = store.load(session.id)
        sqlBefore = committedPlayer(store, session.id)
        assert.throws(
            () => call('DelEgg', { egg_list: [idle, locked] }),
            (error) => error.code === ErrorCode.EggInHatch,
        )
        assert.deepEqual(store.load(session.id), before)
        assert.deepEqual(committedPlayer(store, session.id), sqlBefore)
        const sync = p.byName.get('CSProtoPetEggInfoSync')
        let intercepted = false
        p.encode = function (type, value, ...rest) {
            if (type === sync.rsp && value.egg_infos?.guid?.includes(idle)) {
                intercepted = true
                throw Error('egg-release-sync-codec')
            }
            return encode.call(this, type, value, ...rest)
        }
        try {
            assert.throws(() => call('DelEgg', { egg_list: [idle] }), /egg-release-sync-codec/)
            assert(intercepted, 'the deletion sync was produced before the injected encoding failure')
        } finally {
            p.encode = encode
        }
        assert.deepEqual(store.load(session.id), before)
        assert.deepEqual(committedPlayer(store, session.id), sqlBefore)
        const result = call('DelEgg', { egg_list: [idle] })
        assert.deepEqual(p.decode('Rewards', result.find((x) => x.id === 6513).payload).rewards, [])
        assert.deepEqual(p.decode('SCPetEggInfoSync', result.find((x) => x.id === 6518).payload).egg_infos.guid, [idle])
        assert.deepEqual(p.decode('SCPetEggInfoSync', result.find((x) => x.id === 6518).payload).egg_infos.eggs, [])
        assert(result.findIndex((x) => x.id === sync.id) < result.findIndex((x) => x.id === 6513))
        assert.equal(store.load(session.id).state.petEggs.length, 1)
        before = store.load(session.id)
        store.flushPending()
        sqlBefore = committedPlayer(store, session.id)
        assert.deepEqual(sqlBefore.persisted.petEggs, before.state.petEggs)
        assert.throws(
            () => call('DelEgg', { egg_list: [idle] }),
            (error) => error.code === ErrorCode.EggNotExist,
        )
        assert.deepEqual(store.load(session.id), before)
        assert.deepEqual(committedPlayer(store, session.id), sqlBefore)
    } finally {
        p.encode = encode
        store.close()
    }
})
test('release reset boundary is the configured UTC+8 hour', () => {
    const boundary = Date.parse('2026-09-26T04:00:00+08:00') / 1000,
        old = releaseLedger({}, 'pet', boundary - 1, 4)
    old.count = 30
    const state = { releaseLedgers: { pet: old } }
    assert.equal(releaseLedger(state, 'pet', boundary - 1, 4).count, 30)
    assert.equal(releaseLedger(state, 'pet', boundary, 4).count, 0)
    assert.throws(() => releaseLedger({}, 'pet', boundary, NaN))
})
