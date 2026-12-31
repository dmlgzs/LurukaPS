import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables, heroData, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { fixtureStore } from './helpers/committed-player.js'
import { Game } from '../src/game.js'
import { heroPublishedSkills, heroSkillSlotBindings, heroSkillSlots, pairs } from '../src/battle.js'
import { playerDataWire } from '../src/player-data-wire.js'
import { AdminAssets } from '../src/admin-assets.js'
import { syncCurrencyMirrors } from '../src/currency.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables)
const actor = () => ({
    ...heroData(101010, 1),
    hero_lv: 30,
    hero_rank: 3,
    rune_ids: [11, 0, 0, 16, 0],
    hero_skin: 1010101,
})
const expected = [3, 3, 1, 2, 1, 1]

test('current owned hero player-data projection matches battle levels without changing saved base levels', () => {
    const hero = actor(),
        player = { heros_info: { heros: [hero], battle_infos: [] } }
    const saved = structuredClone(player),
        context = { tables }
    for (const schema of ['cs.PlayerData', 'cs.SCEnterGame', 'cs.SCCreatePlayer']) {
        const wrapped = schema === 'cs.PlayerData' ? player : { data: player }
        for (let count = 0; count < 2; count++) {
            const projected = playerDataWire(schema, wrapped, context)
            assert.deepEqual((projected.data ?? projected).heros_info.heros[0].system_skill_levels, expected)
            assert.deepEqual(player, saved)
        }
    }
    const battle = heroPublishedSkills(tables, { player }, hero)
    for (const [slot, id] of tables.find('hero', hero.conf_id).skillSystem.split('|').map(Number).entries())
        assert.equal(battle.find((row) => row.skill_id === id).skill_lv, expected[slot])
    assert.equal(battle.find((row) => row.skill_id === 1010100113).skill_lv, expected[2])
    const sparse = { heros_info: { heros: [{ guid: hero.guid }], battle_infos: [] } }
    assert.deepEqual(playerDataWire('cs.PlayerData', sparse, context), sparse)
    for (const marker of [{ trail: true }, { type: 2 }, { abyss: true }]) {
        const snapshot = { heros_info: { heros: [{ ...hero, ...marker }] } }
        assert.deepEqual(playerDataWire('cs.PlayerData', snapshot, context), snapshot)
    }
    assert.equal(playerDataWire('cs.UnrelatedActor', player, context), player)
})

test('slot lookups reuse definitions but switch immediately on outfit and grade changes', () => {
    const source = new Tables(cfg.tables)
    const find = source.find.bind(source)
    let reads = 0
    source.find = (name, id) => {
        if (name === 'skill') reads++
        return find(name, id)
    }
    const hero = actor(),
        slots = (id) => heroSkillSlots(source, {}, hero, id)
    const first = slots(1010100113)
    assert.deepEqual([...first], [4])
    assert(reads > 0)
    first.clear()
    reads = 0
    assert(slots(1010100113).has(4))
    assert(slots(10101013).has(4))
    assert.equal(reads, 0)
    hero.hero_skin = 101010
    assert.equal(slots(1010100113), undefined)
    hero.hero_skin = 1010101
    hero.system_skill_levels = [1, 1, 7, 1, 1, 1]
    assert(slots(1010100113).has(4))
    assert.equal(heroPublishedSkills(source, {}, hero).find((row) => row.skill_id === 1010100113).skill_lv, 7)
    const other = heroData(101003, 1)
    other.hero_grade = 1
    assert.equal(heroSkillSlots(source, {}, other, 10100343), undefined)
    other.hero_grade = 2
    assert(heroSkillSlots(source, {}, other, 10100343).has(3))
    other.hero_grade = 1
    assert.equal(heroSkillSlots(source, {}, other, 10100343), undefined)
})

test('10006 permanent hero lists exclude level-only and non-cast entries and preserve the alternate outfit skill', () => {
    const hero = actor()
    const published = heroPublishedSkills(tables, {}, hero)
    assert.equal(tables.find('skill', 10101017), undefined)
    assert(!published.some((row) => row.skill_id === 10101017))
    const slots = heroSkillSlotBindings(tables, {}, hero)
    assert(!slots.has(10101017))
    assert(slots.get(1010100113).has(4))
    assert(slots.get(10101013).has(4))
    const other = heroPublishedSkills(tables, {}, heroData(199008, 1))
    assert.equal(tables.find('skill', 19900842).skillType, 2)
    assert(!other.some((row) => row.skill_id === 19900842))
    assert(other.some((row) => row.skill_id === 19900801 && row.skill_slot === 1))
})

test('10006 trial actors use executable slots only and preserve distinct slot bindings for one skill', () => {
    const trial = (id) => {
        const row = tables.find('hero_interim', id)
        return {
            ...heroData(row.heroId, 1),
            guid: ((5n << 56n) | (BigInt(id) << 32n) | 1n).toString(),
            trail: true,
            type: row.heroType,
            hero_lv: row.level,
            hero_rank: row.rank,
            system_skill_levels: row.skilllevel.split('|').map(Number),
        }
    }
    const partner = trial(30007)
    assert.equal(partner.conf_id, 199008)
    const skills = heroPublishedSkills(tables, {}, partner)
    assert.equal(skills.length, 35)
    assert(!skills.some((s) => s.skill_id === 19900817 || s.skill_id === 19900842))
    assert.deepEqual(
        skills
            .filter((s) => s.skill_id === 19900848)
            .map((s) => s.skill_slot)
            .sort((a, b) => a - b),
        [0, 103],
    )
    assert(!heroSkillSlotBindings(tables, {}, partner).has(19900817))
})

test('10006 links combo, aerial and backup levels to their own parent without changing slot bindings', () => {
    const hero = { ...actor(), hero_rank: 1, rune_ids: [], system_skill_levels: [7, 5, 7, 5, 1, 1] }
    const skills = heroPublishedSkills(tables, {}, hero)
    const level = (id, slot) => skills.find((s) => s.skill_id === id && s.skill_slot === slot)?.skill_lv
    assert.equal(level(10101002, 0), 7)
    assert.equal(level(10101010, 2), 7)
    assert.equal(level(10101011, 301), 7)
    assert.equal(level(10101015, 204), 7)
    assert.equal(level(1010100113, 4), 7)
    assert.equal(level(10101025, 207), 5)
    assert.equal(level(10101026, 208), 5)
    assert.equal(level(10101049, 0), 5)
    assert.equal(level(10101048, 103), 1)
    assert.equal(level(10101041, 0), 1)
})

test('rune equip, base upgrade, rank transition and relog publish final levels exactly once', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hero-skill-presentation-'))
    const filename = path.join(dir, 'save.sqlite'),
        protocol = new Protocol(cfg.base)
    let store = fixtureStore(filename),
        game = new Game(protocol, store, tables),
        session = {},
        seq = 1
    const call = (name, data = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
    }
    const state = () => store.load(session.id).state
    const hero = () => state().player.heros_info.heros.find((h) => h.conf_id === 101010)
    const published = (packets, name) => {
        const entry = protocol.byName.get('CSProto' + name)
        const h = packets
            .filter((p) => p.id === entry.id)
            .flatMap((packet) => {
                const body = protocol.decode(entry.rsp, packet.payload)
                return (body.data ?? body).heros_info?.heros ?? []
            })
            .find((h) => h.conf_id === 101010)
        assert(h, name)
        return h
    }
    try {
        call('EnterGame', { open_id: 'hero-skill-presentation' })
        call('GMCommand', { command: Buffer.from('give 1 101010 1').toString('base64') })
        store.transact(session.id, 0, (s) => {
            Object.assign(
                s.player.heros_info.heros.find((h) => h.conf_id === 101010),
                actor(),
            )
            s.player.basic_info.gold = 500000
            syncCurrencyMirrors(s.player)
        })
        session = {}
        assert.deepEqual(
            published(call('EnterGame', { open_id: 'hero-skill-presentation' }), 'EnterGame').system_skill_levels,
            expected,
        )
        const gold = state().player.basic_info.gold
        const upgrade = call('LvUpSkill', { hero_id: hero().guid, skill_id: 1 })
        assert.deepEqual(published(upgrade, 'SyncPlayerData').system_skill_levels, [3, 4, 1, 2, 1, 1])
        assert.equal(hero().system_skill_levels[1], 2)
        assert.equal(state().player.basic_info.gold, gold - 2000, 'Upgrade costs use the saved base level')
        const rune = tables.find('talent_rune', 13)
        const costs = [
            { item_type: 3, item_id: rune.runeItem, item_num: 1 },
            ...[...pairs(rune.equipRuneCoin)].map(([item_id, item_num]) => ({ item_type: 10, item_id, item_num })),
            { item_type: 10, item_id: 2, item_num: rune.equipRuneThroughCoin },
        ]
        for (const item of costs.filter((item) => item.item_id !== 2))
            call('GMCommand', {
                command: Buffer.from(`give ${item.item_type} ${item.item_id} ${item.item_num}`).toString('base64'),
            })
        const equipped = call('HeroRuneEquip', {
            hero_id: hero().guid,
            slot_ids: [1],
            costItems: costs,
            useGiftItem: false,
        })
        assert.deepEqual(published(equipped, 'SyncPlayerData').system_skill_levels, [3, 4, 1, 3, 1, 1])
        const before = structuredClone(hero())
        call('HeroRuneEquip', { hero_id: hero().guid, slot_ids: [1] })
        assert.deepEqual(hero(), before)
        store.transact(session.id, 0, (s) => {
            const h = s.player.heros_info.heros.find((h) => h.conf_id === 101010)
            h.rune_ids = tables
                .get('talent_rank')
                .find((r) => r.heroId === h.conf_id && r.rank === 3)
                .rankBreakthroughItem.split('|')
                .map(Number)
            h.hero_lv = 100
        })
        const rank = call('HeroRuneLevelUp', { hero_id: hero().guid })
        assert.deepEqual(published(rank, 'SyncPlayerData').system_skill_levels, [3, 4, 2, 3, 1, 1])
        assert.deepEqual(hero().rune_ids, [0, 0, 0, 0, 0])
        assert.deepEqual(hero().system_skill_levels, [1, 2, 1, 1, 1, 1])
        store.close()
        store = fixtureStore(filename)
        game = new Game(protocol, store, tables)
        session = {}
        assert.deepEqual(
            published(call('EnterGame', { open_id: 'hero-skill-presentation' }), 'EnterGame').system_skill_levels,
            [3, 4, 2, 3, 1, 1],
        )
        assert.deepEqual(hero().system_skill_levels, [1, 2, 1, 1, 1, 1])
    } finally {
        store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('GM separates editable base levels from read-only rune bonus and final levels', () => {
    const protocol = new Protocol(cfg.base),
        store = fixtureStore(':memory:'),
        game = new Game(protocol, store, tables)
    try {
        const state = seedPlayer(tables, 1, 'hero-skill-admin')
        const h = actor()
        state.player.heros_info.heros.push(h)
        const assets = new AdminAssets({ game, protocol }),
            before = structuredClone(state)
        const detail = assets.detail(state, 'heroes', h.guid)
        assert.deepEqual(
            detail.skillLevels.map((s) => s.baseLevel),
            [1, 1, 1, 1, 1, 1],
        )
        assert.deepEqual(
            detail.skillLevels.map((s) => s.runeBonus),
            [2, 2, 0, 1, 0, 0],
        )
        assert.deepEqual(
            detail.skillLevels.map((s) => s.effectiveLevel),
            expected,
        )
        assert(detail.fields.find((f) => f.key === 'skill1').label.includes('基础'))
        assert.deepEqual(state, before)
        assets.apply(state, { kind: 'heroes', key: h.guid, action: 'update', changes: { skill1: 2 } })
        assert.equal(h.system_skill_levels[1], 2)
        assert.equal(assets.detail(state, 'heroes', h.guid).skillLevels[1].effectiveLevel, 4)
        const unchanged = structuredClone(state)
        assert.throws(() =>
            assets.apply(state, { kind: 'heroes', key: h.guid, action: 'update', changes: { effectiveLevel: 9 } }),
        )
        assert.deepEqual(state, unchanged)
    } finally {
        store.close()
    }
})
