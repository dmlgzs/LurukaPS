import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { heroModules, pairs } from '../src/battle.js'
import { ornamentSkills } from '../src/hero-equipment.js'
import { ErrorCode } from '../src/error-codes.js'
const cfg = configuration(),
    t = new Tables(cfg.tables),
    p = new Protocol(cfg.base)
test('ornament set skills activate at configured piece counts and disappear below that threshold', () => {
    const set = t
        .get('accessory_set')
        .find((row) => row.skill && t.get('accessory').some((item) => item.setId === row.id))
    const configs = [
        ...new Map(
            t
                .get('accessory')
                .filter((item) => item.setId === set.id)
                .map((item) => [item.type, item]),
        ).values(),
    ]
    const [required, skill] = [...pairs(set.skill)][0]
    const hero = { guid: '1', oguid: Array.from({ length: required }, (_, i) => i + 1) }
    const state = { ornaments: hero.oguid.map((guid, i) => ({ guid, id: configs[i].id, wear_hero: hero.guid })) }
    assert.ok(ornamentSkills(t, state, hero).some((row) => row.skill_id === skill))
    hero.oguid.pop()
    assert.ok(!ornamentSkills(t, state, hero).some((row) => row.skill_id === skill))
})
function fixture(name, { heroes = [], souls = [] } = {}) {
    const store = new Store(':memory:'),
        game = new Game(p, store, t),
        session = {}
    let seq = 1
    const call = (name, r = {}) => {
        const e = p.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, payload: p.encode(e.req, r) })
    }
    call('EnterGame', { open_id: name })
    // Narrow trusted asset preparation through the current writer; keep the
    // default normal factory and do not gift unrelated catalogue assets.
    const commands = [...heroes.map((id) => `give 1 ${id} 1`), ...souls.map((id) => `give 9 ${id} 1`)]
    if (commands.length)
        call('GMCommands', { cmds: commands.map((command) => ({ command: Buffer.from(command).toString('base64') })) })
    const known = new Map(
        store.load(session.id).state.player.soulessence_infos.soulessences.map((item) => [item.id, item.guid]),
    )
    return { store, session, call, state: () => store.load(session.id).state, guid: (id) => known.get(id) }
}
test('actual four-slot rune request uses rank table costs, aggregates gold, synchronizes bonuses and is replay-safe', () => {
    const f = fixture('rune-equip', { heroes: [108001] })
    try {
        let request
        f.store.transact(f.session.id, 0, (s) => {
            const h = s.player.heros_info.heros.find((x) => x.conf_id === 108001)
            const rank = t.get('talent_rank').find((x) => x.heroId === h.conf_id && x.rank === h.hero_rank)
            const runes = String(rank.rankBreakthroughItem)
                .split('|')
                .map(Number)
                .slice(0, 4)
                .map((id) => t.find('talent_rune', id))
            request = {
                hero_id: h.guid,
                slot_ids: [0, 1, 2, 3],
                costItems: runes.flatMap((r) => [
                    { item_type: 3, item_id: r.runeItem, item_num: 1 },
                    ...[...pairs(r.equipRuneCoin)].map(([item_id, item_num]) => ({ item_type: 10, item_id, item_num })),
                    { item_type: 10, item_id: 2, item_num: r.equipRuneThroughCoin },
                ]),
                useGiftItem: false,
            }
            grantRewards(
                t,
                s,
                request.costItems.map((x) => ({ itemtype: x.item_type, itemid: x.item_id, itemnum: x.item_num })),
            )
        })
        const before = f.state().player.basic_info.gold
        const invalid = structuredClone(request)
        invalid.costItems[0].item_num = 2
        assert.throws(() => f.call('HeroRuneEquip', invalid), /costs do not match table/)
        assert.equal(f.state().player.basic_info.gold, before)
        const packets = f.call('HeroRuneEquip', request)
        const reply = p.decode('SCHeroRuneAttrChange', packets.at(-1).payload)
        assert.ok(reply.atrrs.length)
        const h = f.state().player.heros_info.heros.find((x) => x.guid === request.hero_id)
        assert.ok(h.rune_ids.slice(0, 4).every(Boolean))
        assert.equal(f.state().player.basic_info.gold, before - 4000)
        const snapshot = structuredClone(f.state().player)
        f.call('HeroRuneEquip', request)
        assert.deepEqual(f.state().player, snapshot)
        assert.ok(heroModules(t, f.state(), h).modules[0].sub_modules[0].attrs.attrs.length)
    } finally {
        f.store.close()
    }
})

test('rune material compose validates table unlocks and leaf costs without granting free intermediate runes', () => {
    const f = fixture('rune-material-compose', { heroes: [108001] })
    try {
        let request
        f.store.transact(f.session.id, 0, (state) => {
            const hero = state.player.heros_info.heros.find((x) => x.conf_id === 108001)
            hero.hero_rank = 2
            const rune = t.find('talent_rune', 8)
            const recipe = t.find('talent_rune_compose', rune.runeItem)
            const [type, id, num] = recipe.items.split('#').map(Number)
            request = {
                hero_id: hero.guid,
                slot_ids: [0],
                useGiftItem: true,
                costItems: [
                    { item_type: type, item_id: id, item_num: num },
                    ...[...pairs(rune.equipRuneCoin)].map(([item_id, item_num]) => ({
                        item_type: 10,
                        item_id,
                        item_num,
                    })),
                    { item_type: 10, item_id: 2, item_num: rune.equipRuneThroughCoin },
                ],
            }
            grantRewards(
                t,
                state,
                request.costItems.map((x) => ({ itemtype: x.item_type, itemid: x.item_id, itemnum: x.item_num })),
            )
        })
        const before = structuredClone(f.state().player)
        assert.throws(() => f.call('HeroRuneEquip', request), /recipe locked/)
        assert.deepEqual(f.state().player, before)
        f.store.transact(f.session.id, 0, (state) => {
            state.entrust = { records: { 1: { entrust_star: 1 } } }
        })
        f.call('HeroRuneEquip', request)
        assert.equal(f.state().player.heros_info.heros.find((x) => x.guid === request.hero_id).rune_ids[0], 8)
        assert.ok(!f.state().player.sbag_infos.items.some((x) => x.itemid === 1531001 && x.itemnum > 0))
        assert.ok(
            f
                .state()
                .player.sbag_infos.items.filter((x) => x.itemid === 1530002)
                .every((x) => x.itemnum === 0),
        )
    } finally {
        f.store.close()
    }
})
test('6028 transfers an active set and merges unlocked entries, 6027 explicitly clears both bonus rows', () => {
    const f = fixture('quick-wear-set', { heroes: [108001, 108002] })
    try {
        const [a, b] = [108001, 108002].map(
            (id) => f.state().player.heros_info.heros.find((h) => h.conf_id === id).guid,
        )
        const guids = []
        f.store.transact(f.session.id, 0, (state) => {
            // Long Sky Concerto, slots 2–5. The third and fifth slots share entry 1005.
            for (const itemid of [50026, 50027, 50028, 50029]) {
                const [reward] = grantRewards(t, state, [{ itemtype: 33, itemid, itemnum: 1 }])
                const guid = Number(reward.guid)
                state.ornaments.find((item) => item.guid === guid).grade = 1
                guids.push(guid)
            }
        })
        const wear = (hero_guid, ornament_guids) => f.call('QuickWear', { hero_guid, ornament_guids })
        function bonuses(packets, guid) {
            const hero = packets
                .slice(0, -1)
                .filter((packet) => packet.id === 10006)
                .flatMap((packet) => p.decode(p.byId.get(packet.id).rsp, packet.payload).heros)
                .find((row) => row.hero_guid === guid)
            assert.ok(hero, 'missing equipment update before acknowledgement for ' + guid)
            const rows = hero.modules.find((row) => row.module_type === 2).sub_modules
            const read = (id) => {
                const part = rows.find((row) => row.sub_module_id === id)
                assert.ok(part?.attrs && part.skills)
                const attrs = part.attrs.attrs ?? []
                assert.equal(new Set(attrs.map((row) => row.attr_id)).size, attrs.length)
                return {
                    attrs: Object.fromEntries(attrs.map((row) => [row.attr_id, Number(row.attr_val)])),
                    skills: (part.skills.skills ?? []).map((row) => row.skill_id),
                }
            }
            return { set: read(6), entries: read(7) }
        }
        const expected = (set, attrs) => ({ set, entries: { attrs, skills: [] } })
        const empty = expected({ attrs: {}, skills: [] }, {})
        const two = { attrs: { 2229: 120 }, skills: [] }
        const four = { attrs: two.attrs, skills: [19998201] }
        const full = expected(four, { 1003: 700, 2001: 40, 2005: 400 })
        assert.deepEqual(bonuses(wear(a, guids), a), full)
        const split = wear(b, guids.slice(2))
        assert.deepEqual(bonuses(split, a), expected(two, { 1003: 700, 2005: 300 }))
        assert.deepEqual(bonuses(split, b), expected(two, { 2001: 40, 2005: 300 }))
        const transfer = wear(b, guids.slice(0, 2))
        assert.deepEqual(bonuses(transfer, a), empty)
        assert.deepEqual(bonuses(transfer, b), full)
        assert.deepEqual(bonuses(f.call('RemoveOrnament', { hero_id: b, remove_all: true }), b), empty)
    } finally {
        f.store.close()
    }
})

test('QuickWear transfers five distinct equipment slots, rejects duplicate slots, and clears the former owner', () => {
    const f = fixture('quick-wear', { heroes: [108001, 108002], souls: [10032] })
    try {
        let request, from
        f.store.transact(f.session.id, 0, (s) => {
            const h = s.player.heros_info.heros.find((x) => x.conf_id === 108002),
                old = s.player.heros_info.heros.find((x) => x.conf_id === 108001)
            from = old.guid
            const ids = []
            for (const type of [1, 2, 3, 4, 5]) {
                const custom = t
                    .get('accessory_customed')
                    .find((x) => t.find('accessory', x.accessoryId)?.type === type && !x.grade)
                const reward = grantRewards(t, s, [{ itemtype: 33, itemid: custom.id, itemnum: 1 }])[0]
                ids.push(Number(reward.guid))
            }
            const soul = s.player.soulessence_infos.soulessences.find((x) => x.id === 10032)
            soul.wear_hero = old.guid
            old.wguid = soul.guid
            old.oguid = [...ids]
            for (const item of s.ornaments) item.wear_hero = old.guid
            request = { hero_guid: h.guid, soulessence_guid: soul.guid, ornament_guids: ids }
        })
        assert.throws(
            () =>
                f.call('QuickWear', {
                    ...request,
                    ornament_guids: [request.ornament_guids[0], request.ornament_guids[0]],
                }),
            /selection/,
        )
        f.call('QuickWear', request)
        const h = f.state().player.heros_info.heros.find((x) => x.guid === request.hero_guid),
            old = f.state().player.heros_info.heros.find((x) => x.guid === from)
        assert.deepEqual(h.oguid, request.ornament_guids)
        assert.equal(old.wguid, 0)
        assert.ok(old.oguid.every((x) => x === 0))
        assert.ok(f.state().ornaments.every((x) => x.wear_hero === h.guid))
        assert.ok(
            heroModules(t, f.state(), h).modules.find((x) => x.module_type === 2).sub_modules[0].attrs.attrs.length,
        )
        // Current moduleAccessory.lua sends only changed GUIDs, without zero
        // padding, and omits soulessence_guid when it is not being replaced.
        // A type5 item at list position0 must still move to equipment slot4.
        const partial = { hero_guid: from, ornament_guids: [request.ornament_guids[4]] },
            before = structuredClone(f.state()),
            disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            saved = disk(),
            encode = p.encode
        p.encode = function (type, value) {
            if (type === p.byName.get('CSProtoUpdateOrnament').rsp) throw Error('quick-wear-sync-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('QuickWear', partial), /quick-wear-sync-codec/)
        } finally {
            p.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), saved)
        const changed = f.call('QuickWear', partial),
            current = f.state().player.heros_info.heros.find((x) => x.guid === request.hero_guid),
            recipient = f.state().player.heros_info.heros.find((x) => x.guid === from),
            moved = f.state().ornaments.find((x) => x.guid === partial.ornament_guids[0]),
            ack = changed.findIndex((packet) => packet.id === p.byName.get('CSProtoQuickWear').id),
            ornament = changed.findIndex((packet) => packet.id === p.byName.get('CSProtoUpdateOrnament').id),
            player = changed.findIndex((packet) => packet.id === p.byName.get('CSProtoSyncPlayerData').id)
        assert.deepEqual(current.oguid, [...request.ornament_guids.slice(0, 4), 0])
        assert.deepEqual(recipient.oguid, [0, 0, 0, 0, moved.guid])
        assert.equal(current.wguid, request.soulessence_guid, 'omitting soul selection preserves its actual owner')
        assert.equal(recipient.wguid, 0)
        assert.equal(moved.wear_hero, recipient.guid)
        assert(ornament >= 0 && ornament < ack && player >= 0 && player < ack)
        const cached = p.decode(p.byId.get(changed[ornament].id).rsp, changed[ornament].payload)
        assert.deepEqual(
            cached.ornaments.map((row) => row.guid),
            [moved.guid],
        )
        assert.equal(f.state().ornamentRevision, before.ornamentRevision + 1)
        assert.equal(changed.filter((packet) => packet.id === 6029).length, 1)
        assert.equal(cached.ornaments.find((item) => item.guid === moved.guid).wear_hero, recipient.guid)
    } finally {
        f.store.close()
    }
})

test('a batch may equip one owned rune and craft the other from table materials without reusing reserved stock', () => {
    const f = fixture('mixed-rune-compose', { heroes: [108001] })
    try {
        let request
        f.store.transact(f.session.id, 0, (state) => {
            const h = state.player.heros_info.heros.find((x) => x.conf_id === 108001)
            h.hero_rank = 2
            const rank = t.get('talent_rank').find((x) => x.heroId === h.conf_id && x.rank === 2)
            const runes = rank.rankBreakthroughItem
                .split('|')
                .slice(0, 2)
                .map((id) => t.find('talent_rune', Number(id)))
            const materials = [{ item_type: 3, item_id: runes[0].runeItem, item_num: 1 }]
            for (const part of t.find('talent_rune_compose', runes[1].runeItem).items.split('|')) {
                const [item_type, item_id, item_num] = part.split('#').map(Number)
                materials.push({ item_type, item_id, item_num })
            }
            for (const rune of runes)
                materials.push(
                    ...[...pairs(rune.equipRuneCoin)].map(([item_id, item_num]) => ({
                        item_type: 10,
                        item_id,
                        item_num,
                    })),
                    { item_type: 10, item_id: 2, item_num: rune.equipRuneThroughCoin },
                )
            request = { hero_id: h.guid, slot_ids: [0, 1], costItems: materials, useGiftItem: true }
            grantRewards(
                t,
                state,
                materials.map((x) => ({ itemtype: x.item_type, itemid: x.item_id, itemnum: x.item_num })),
            )
            state.entrust = { records: Object.fromEntries([1, 2, 3, 4, 5, 6].map((id) => [id, { entrust_star: 3 }])) }
        })
        f.call('HeroRuneEquip', request)
        assert.ok(
            f
                .state()
                .player.heros_info.heros.find((x) => x.guid === request.hero_id)
                .rune_ids.slice(0, 2)
                .every(Boolean),
        )
    } finally {
        f.store.close()
    }
})
test('a hero-side binding prevents a worn soul being spent by 6047, 6050 or 6051', () => {
    const f = fixture('soul-reverse-binding', { heroes: [107002], souls: [10044, 10044] })
    try {
        const [target, material] = f.state().player.soulessence_infos.soulessences
        f.store.transact(f.session.id, 0, (s) => {
            grantRewards(t, s, [{ itemtype: 10, itemid: 2, itemnum: 100000 }])
            s.player.heros_info.heros.find((h) => h.conf_id === 107002).wguid = material.guid
            Object.assign(
                s.player.soulessence_infos.soulessences.find((item) => item.guid === material.guid),
                { lock: false, wear_hero: '0' },
            )
        })
        const before = f.state()
        const reject = (name, request, code) => {
            assert.throws(
                () => f.call(name, request),
                (err) => err.code === code,
            )
            assert.deepEqual(f.state(), before)
        }
        reject('ComposeSoulEssence', { guid: target.guid, costs: [material.guid] }, ErrorCode.WearSoulEssence)
        reject('RisingStarSoulEssence', { guid: target.guid, guids: [material.guid] }, ErrorCode.WearSoulEssence)
        reject('DecomposeSoulEssence', { guids: [material.guid] }, ErrorCode.SoulEssenceOnWear)
    } finally {
        f.store.close()
    }
})
test('logged soul XP item consumes the table XP and gold, rejects self/locked fodder, and updates before reward ACK', () => {
    const f = fixture('soul-compose', { souls: [10044, 10001] })
    try {
        f.store.transact(f.session.id, 0, (s) =>
            grantRewards(t, s, [
                { itemtype: 3, itemid: 400000, itemnum: 2 },
                { itemtype: 10, itemid: 2, itemnum: 1000 },
            ]),
        )
        const target = f.state().player.soulessence_infos.soulessences.find((x) => x.guid === f.guid(10044)),
            before = f.state().player.basic_info.gold
        const packets = f.call('ComposeSoulEssence', {
            guid: f.guid(10044),
            costs: [],
            cost_items: [{ id: 400000, num: 1 }],
        })
        const updated = f.state().player.soulessence_infos.soulessences.find((x) => x.guid === f.guid(10044))
        assert.equal(f.state().dailyActive.day.counts[15001] ?? 0, updated.lv > target.lv ? 1 : 0)
        assert.equal(
            t
                .get('soulessence_level')
                .find((x) => x.rarity === t.find('soulessence', updated.id).rarity && x.lv === updated.lv).exp_all +
                updated.exp,
            t
                .get('soulessence_level')
                .find((x) => x.rarity === t.find('soulessence', target.id).rarity && x.lv === target.lv).exp_all +
                target.exp +
                100,
        )
        assert.equal(f.state().player.basic_info.gold, before - 20)
        assert.equal(packets.at(-1).id, 6047)
        assert(
            !packets.some((packet) => [10006, 10009].includes(packet.id)),
            'an unworn soul cannot change combat actors',
        )
        assert.equal(packets.filter((packet) => packet.id === 5008).length, 1)
        assert.ok(packets.slice(0, -1).some((x) => x.id === p.byName.get('CSProtoSyncPlayerData').id))
        assert.throws(() => f.call('ComposeSoulEssence', { guid: f.guid(10044), costs: [f.guid(10044)] }), /self soul/)
        assert.throws(
            () => f.call('ComposeSoulEssence', { guid: f.guid(10044), costs: [f.guid(10001)] }),
            (error) => error.code === ErrorCode.SoulEssenceCostLock,
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.player.soulessence_infos.soulessences.find((x) => x.guid === f.guid(10001)).lock = false
        })
        const consumed = f.call('ComposeSoulEssence', { guid: f.guid(10044), costs: [f.guid(10001)] })
        assert.ok(!f.state().player.soulessence_infos.soulessences.some((x) => x.guid === f.guid(10001)))
        assert.ok(
            consumed
                .filter((x) => x.id === p.byName.get('CSProtoSyncPlayerData').id)
                .some((x) => p.decode('PlayerData', x.payload).soulessence_infos?.del_pos?.includes(f.guid(10001))),
        )
        const beforeBad = structuredClone(f.state().player)
        assert.throws(
            () => f.call('ComposeSoulEssence', { guid: f.guid(10044), cost_items: [{ id: 306000, num: 1 }] }),
            /experience item/,
        )
        assert.deepEqual(f.state().player, beforeBad)
    } finally {
        f.store.close()
    }
})

test('equipment ownership, missing configuration, lock/wear and level cap have distinct native errors and roll back', () => {
    const f = fixture('equipment-error-codes', { heroes: [108001], souls: [10044, 10001] })
    const fail = (name, request, code) => {
        const before = structuredClone(f.state().player)
        assert.throws(
            () => f.call(name, request),
            (error) => error.code === code,
        )
        assert.deepEqual(f.state().player, before)
    }
    try {
        const h = f.state().player.heros_info.heros.find((x) => x.conf_id === 108001)
        fail('QuickWear', { hero_guid: '1' }, ErrorCode.HeroNotExist)
        fail('QuickWear', { hero_guid: h.guid, ornament_guids: [0xffffffff] }, ErrorCode.OrnamentNotExist)
        fail('QuickWear', { hero_guid: h.guid, soulessence_guid: 0xffffffff }, ErrorCode.SoulEssenceNotExist)
        fail('HeroRuneEquip', { hero_id: h.guid, slot_ids: [99] }, ErrorCode.HeroSlotIdNotExist)
        fail('ComposeSoulEssence', { guid: 0xffffffff, costs: [f.guid(10001)] }, ErrorCode.SoulEssenceNotExist)
        fail('ComposeSoulEssence', { guid: f.guid(10044), costs: [0xffffffff] }, ErrorCode.SoulEssenceCostNotEnough)
        fail('ComposeSoulEssence', { guid: f.guid(10044), costs: [f.guid(10001)] }, ErrorCode.SoulEssenceCostLock)
        f.store.transact(f.session.id, 0, (state) => {
            const source = state.player.soulessence_infos.soulessences.find((x) => x.guid === f.guid(10001))
            source.lock = false
            source.wear_hero = h.guid
        })
        fail('ComposeSoulEssence', { guid: f.guid(10044), costs: [f.guid(10001)] }, ErrorCode.WearSoulEssence)
        f.store.transact(f.session.id, 0, (state) => {
            const source = state.player.soulessence_infos.soulessences.find((x) => x.guid === f.guid(10001))
            source.wear_hero = '0'
            source.id = 0xffffffff
        })
        fail('ComposeSoulEssence', { guid: f.guid(10044), costs: [f.guid(10001)] }, ErrorCode.SoulEssenceCostConfNot)
        f.store.transact(f.session.id, 0, (state) => {
            const target = state.player.soulessence_infos.soulessences.find((x) => x.guid === f.guid(10044))
            const rank = t.get('soulessence_rank').find((x) => x.relatedId === target.id && x.rank === target.rank)
            target.lv = rank.rankLevelLimit
        })
        fail(
            'ComposeSoulEssence',
            { guid: f.guid(10044), cost_items: [{ id: 400000, num: 1 }] },
            ErrorCode.SoulEssenceNoConfig,
        )
    } finally {
        f.store.close()
    }
})

test('quick wear preserves native profession priority semantics without inventing a profession equip ban', () => {
    const f = fixture('quick-wear-profession-priority', { heroes: [108002], souls: [10001] })
    try {
        const h = f.state().player.heros_info.heros.find((x) => x.conf_id === 108002)
        const profession = t.find('hero', h.conf_id).position
        const soul = f.state().player.soulessence_infos.soulessences.find((x) => {
            const cfg = t.find('soulessence', x.id)
            return cfg.validProfession && cfg.validProfession !== profession
        })
        assert.ok(soul)
        f.call('QuickWear', { hero_guid: h.guid, soulessence_guid: soul.guid })
        assert.equal(f.state().player.heros_info.heros.find((x) => x.guid === h.guid).wguid, soul.guid)
    } finally {
        f.store.close()
    }
})
