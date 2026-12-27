import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Store } from '../src/store.js'
import { Protocol } from '../src/protocol.js'
import { trialOrnaments, trialRuneIds } from '../src/trial-equipment.js'
import { heroModules } from '../src/battle.js'
import { ornamentAttributes, ornamentSkills } from '../src/hero-equipment.js'
import { ornamentEntryEffects } from '../src/ornament-entry-effects.js'
import { createCustomOrnaments } from '../src/ornaments.js'
import { nextOrnamentLevel } from '../src/ornament-upgrade.js'
import { playerDataWire } from '../src/player-data-wire.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
const heroFor = (row) => ({
    guid: ((5n << 56n) | (BigInt(row.id) << 32n) | 1n).toString(),
    conf_id: row.heroId,
    hero_lv: row.level,
    hero_rank: row.rank,
    hero_star: row.starLevel,
    hero_grade: row.gradeLevel,
    system_skill_levels: row.skilllevel.split('|').map(Number),
    rune_ids: trialRuneIds(tables, row),
    trail: true,
    type: row.heroType,
    wguid: 0,
    pet_id: '0',
    favorability_lv: 1,
})
const code = (expected) => (error) => error.code === expected
function provider(overrides = {}) {
    return {
        get(name) {
            assert.notEqual(name, 'accessory_interim', 'never read a legacy interim equipment table')
            return overrides[name] ?? tables.get(name)
        },
        find(name, id) {
            assert.notEqual(name, 'accessory_interim', 'never fallback to legacy interim equipment IDs')
            return this.get(name).find((row) => row.id === id)
        },
    }
}
const projection = (source, state, hero) => {
    const entry = protocol.byName.get('CSProtoHeroAttrInfoSync')
    return protocol.decode(entry.rsp, protocol.encode(entry.rsp, { heros: [heroModules(source, state, hero)] }))
        .heros[0]
}
const parts = (info) => info.modules.find((module) => module.module_type === 2).sub_modules
function equipment(info) {
    const attrs = new Map()
    for (const sub of parts(info))
        for (const { attr_id, attr_val } of sub.attrs.attrs)
            attrs.set(attr_id, (attrs.get(attr_id) ?? 0) + Number(attr_val))
    return {
        attrs: { attrs: [...attrs].map(([attr_id, attr_val]) => ({ attr_id, attr_val })) },
        skills: { skills: parts(info).flatMap((sub) => sub.skills.skills) },
    }
}

test('5988 and 10006 agree on cultivation trial rune levels without stacking the template preview', () => {
    const state = seedPlayer(tables, 1, 'trial-rune-levels')
    const hero = heroFor(tables.find('hero_interim', 30009))
    const second = heroFor(tables.find('hero_interim', 31009))
    const unrelated = heroFor(tables.find('hero_interim', 6000033))
    const snapshot = { trial_heros: [hero, second, unrelated], trial_pets: [] }
    const saved = structuredClone(snapshot)
    const schema = protocol.byId.get(5988).rsp
    const wire = playerDataWire(schema, snapshot, { tables, protocol })
    const sent = protocol.decode(schema, protocol.encode(schema, wire))
    const expected = [7, 5, 7, 5, 1, 1]
    for (const [i, actor] of [hero, second].entries()) {
        assert.deepEqual(sent.trial_heros[i].system_skill_levels, expected)
        const base = projection(tables, state, actor).modules.find((m) => m.module_type === 0)
        const skills = new Map(base.sub_modules[0].skills.skills.map((s) => [s.skill_id, s.skill_lv]))
        const system = tables.find('hero', actor.conf_id).skillSystem.split('|').map(Number)
        assert.deepEqual(
            system.map((id) => skills.get(id)),
            expected,
        )
        assert.equal(skills.get(actor.conf_id * 100 + 10), 7)
        assert.equal(skills.get(actor.conf_id * 100 + 25), 5)
    }
    assert.deepEqual(sent.trial_heros[2].system_skill_levels, unrelated.system_skill_levels)
    assert.deepEqual(snapshot, saved)
})

test('10006 shares soul rank and grade scans across trial loads and matches captured soul bonuses', () => {
    const state = seedPlayer(tables, 1, 'trial-soul-effects')
    let reads = 0
    const measured = (name) =>
        new Proxy(tables.get(name), {
            get(rows, key) {
                if (typeof key === 'string' && /^\d+$/.test(key)) reads++
                return rows[key]
            },
        })
    const source = provider({
        soulessence_rank: measured('soulessence_rank'),
        soulessence_grade: measured('soulessence_grade'),
    })
    const hero = heroFor(tables.find('hero_interim', 30009))
    const soul = () => projection(source, state, hero).modules.find((m) => m.module_type === 1).sub_modules[0]
    const first = soul()
    assert.deepEqual(Object.fromEntries(first.attrs.attrs.map((a) => [a.attr_id, Number(a.attr_val)])), {
        1: 5340000,
        3: 1220000,
        5: 29600000,
        2229: 224,
    })
    assert.deepEqual(
        first.skills.skills.map((s) => [s.skill_id, s.skill_lv]),
        [[1900570, 5]],
    )
    const cold = reads
    assert.deepEqual(soul(), first)
    assert.equal(reads, cold)
    assert.equal(cold, tables.get('soulessence_rank').length + tables.get('soulessence_grade').length)
})

test('10006 trial 30009 reproduces the captured slots, two elemental bonuses and two active sets', () => {
    const hero = heroFor(tables.find('hero_interim', 30009))
    const state = seedPlayer(tables, 1, 'trial-ornament-slots')
    const info = projection(tables, state, hero)
    const slots = parts(info)
        .map((s) => [
            s.sub_module_id,
            Object.fromEntries(s.attrs.attrs.map((a) => [a.attr_id, Number(a.attr_val)])),
            s.skills.skills.map((x) => x.skill_id),
        ])
        .sort((a, b) => a[0] - b[0])
    assert.deepEqual(slots, [
        [0, { 52: 1440, 1001: 1200 }, []],
        [1, { 2005: 1256 }, []],
        [2, { 2003: 59 }, []],
        [3, { 58: 1440, 1001: 1200 }, []],
        [4, { 58: 1440, 105: 1200 }, []],
        [6, { 2229: 240 }, []],
        [7, { 2001: 40, 1003: 1700, 2003: 30, 1005: 450, 231: 175, 2005: 400, 2229: 30, 1001: 450 }, [19991014]],
    ])
    const attrs = ornamentAttributes(tables, state, hero)
    assert.equal(attrs.get(58), 2880)
    assert.equal(attrs.get(2229), 270)
})

test('current four linked loadouts parse id/level/grade/quality exactly; missing64701 hero remains a separate current reference gap', () => {
    for (const id of [624601, 624602, 6000033, 64701]) {
        const row = tables.find('hero_interim', id),
            items = trialOrnaments(provider(), row)
        assert.equal(items.length, 5)
        assert.deepEqual(items[0], {
            id: id === 6000033 ? 1371711 : 1467311,
            lv: id === 6000033 ? 1 : 5,
            grade: 1,
            quality: 1,
            infos: [],
        })
        assert(items.every((item) => item.grade === 1 && item.quality === 1 && item.infos.length === 0))
        assert.equal(!!tables.find('hero', row.heroId), id !== 64701)
    }
    assert.equal(tables.find('hero_interim', 64701).heroId, 199011)
})

test('current short tuple tails default to zero and plain IDs never become accessory_interim keys', () => {
    const source = provider()
    for (const [text, expected] of [
        ['1467311', { lv: 0, grade: 0, quality: 0 }],
        ['1467311#5', { lv: 5, grade: 0, quality: 0 }],
        ['1467311#5#1', { lv: 5, grade: 1, quality: 0 }],
    ]) {
        assert.deepEqual(trialOrnaments(source, { accessorySet: text }), [{ id: 1467311, ...expected, infos: [] }])
    }
    assert.deepEqual(
        trialOrnaments(source, { accessorySet: '1467311#5#1#1|1467411' }).map((item) => item.quality),
        [1, 0],
    )
    assert(!tables.find('accessory', 201))
    assert.throws(() => trialOrnaments(source, { accessorySet: '201' }), code(ErrorCode.OrnamentConfFail))
})

test('three actual tuple sets reach real attribute/skill wire modules and survive save reload without owned equipment grants', () => {
    const store = new Store(':memory:')
    try {
        const login = store.login('current-trial-equipment', (id, name) => seedPlayer(tables, id, name))
        store.transact(login.id, 0, (state) => {
            createCustomOrnaments(tables, state, 50001, 1, () => 0)
        })
        const before = store.load(login.id).state
        const expected = new Map([
            [624601, { hp: 2306, def: 99, atk: 100 }],
            [624602, { hp: 2306, def: 99, atk: 100 }],
            [6000033, { hp: 1608, def: 54, atk: 105 }],
        ])
        const serialized = []
        for (const [id, want] of expected) {
            const row = tables.find('hero_interim', id),
                hero = heroFor(row),
                items = trialOrnaments(tables, row),
                effects = ornamentEntryEffects(tables, items)
            assert(effects.entries.length > 0, 'configured grade1 entries are actually consumed')
            assert.equal(
                effects.skills.length,
                0,
                'these current grade1 entries are stat entries; do not invent battle skills from entry IDs',
            )
            const info = projection(tables, before, hero),
                sub = equipment(info),
                attrs = new Map(sub.attrs.attrs.map((row) => [row.attr_id, Number(row.attr_val)]))
            assert.equal(attrs.get(2005), want.hp)
            assert.equal(attrs.get(2003), want.def)
            assert.equal(attrs.get(2001), want.atk)
            const set = parts(info).find((sub) => sub.sub_module_id === 6)
            assert.deepEqual(
                set.attrs.attrs.map((a) => [a.attr_id, Number(a.attr_val)]),
                [[1001, 1000]],
            )
            assert.deepEqual(
                sub.skills.skills.map((row) => row.skill_id).sort((a, b) => a - b),
                [19998209],
            )
            assert.deepEqual(new Map(ornamentAttributes(tables, before, hero)), attrs)
            assert.deepEqual(
                ornamentSkills(tables, before, hero)
                    .map((row) => row.skill_id)
                    .sort((a, b) => a - b),
                [19998208, 19998209],
            )
            const noQuality = provider({
                hero_interim: tables.get('hero_interim').map((item) =>
                    item.id === id
                        ? {
                              ...item,
                              accessorySet: item.accessorySet
                                  .split('|')
                                  .map((token) => {
                                      const p = token.split('#')
                                      p[3] = '0'
                                      return p.join('#')
                                  })
                                  .join('|'),
                          }
                        : item,
                ),
            })
            assert(
                attrs.get(2005) > ornamentAttributes(noQuality, before, hero).get(2005),
                'quality1 current main-attribute multiplier is retained',
            )
            serialized.push({ id, hero, info })
            assert.deepEqual(
                projection(tables, before, hero),
                info,
                'repeated projection neither rerolls nor mutates cached gear',
            )
        }
        store.transact(login.id, 0, (state) => {
            state.trialEquipmentVerification = serialized.map(({ id, hero }) => ({ id, hero }))
        })
        const saved = store.load(login.id).state,
            assets = (state) => ({
                ornaments: state.ornaments,
                heros: state.player.heros_info,
                souls: state.player.soulessence_infos,
                bag: state.player.sbag_infos,
                nextOrnamentGuid: state.nextOrnamentGuid,
            })
        assert.deepEqual(assets(saved), assets(before))
        for (const { id, hero } of saved.trialEquipmentVerification) {
            const want = serialized.find((item) => item.id === id)
            assert.deepEqual(projection(tables, saved, hero), want.info)
        }
        assert.deepEqual(
            assets(store.load(login.id).state),
            assets(before),
            'save reload/projection adds no owned GUID, bag or acquisition',
        )
    } finally {
        store.close()
    }
})

test('returning to an unequipped owned actor explicitly clears module2 attributes and skills', () => {
    const row = tables.find('hero_interim', 624601),
        hero = heroFor(row),
        state = seedPlayer(tables, 1, 'trial-cache-clear')
    const before = structuredClone(state),
        active = equipment(projection(tables, state, hero))
    assert(active.attrs.attrs.length > 0 && active.skills.skills.length > 0)
    const owned = { ...hero, guid: '12345', trail: false, oguid: [] }
    const empty = projection(tables, state, owned)
    assert.deepEqual(
        parts(empty).map((s) => s.sub_module_id),
        [0, 1, 2, 3, 4, 6, 7],
    )
    const cleared = equipment(empty)
    assert.deepEqual(cleared.attrs.attrs, [])
    assert.deepEqual(cleared.skills.skills, [])
    assert.deepEqual(state, before)
})

test('malformed tuples and unknown current level/grade/quality reject instead of truncating or flattening values', () => {
    for (const accessorySet of [
        '0#1#1#1',
        '1467311#-1#1#1',
        '1467311##1#1',
        '1467311#1#1#1#1',
        '1467311#1.5#1#1',
        '1467311#4294967296#1#1',
        '1467311|1467311',
    ])
        assert.throws(() => trialOrnaments(tables, { accessorySet }), code(ErrorCode.GameConfig))
    assert.throws(() => trialOrnaments(tables, { accessorySet: '4294967295#1#1#1' }), code(ErrorCode.OrnamentConfFail))
    assert.throws(() => trialOrnaments(tables, { accessorySet: '1467311#999#1#1' }), code(ErrorCode.OrnamentConfFail))
    assert.throws(() => trialOrnaments(tables, { accessorySet: '1467311#5#999#1' }), code(ErrorCode.GameConfig))
    assert.throws(() => trialOrnaments(tables, { accessorySet: '1467311#5#1#999' }), code(ErrorCode.OrnamentConfFail))
    const damaged = tables.find('hero_interim', 9000013)
    assert(damaged.accessorySet.split('|').some((token) => token.split('#').length > 4))
    assert.throws(
        () => trialOrnaments(tables, damaged),
        code(ErrorCode.GameConfig),
        'actual unlinked malformed debug row is not silently repaired',
    )
})

test('6021 and trial equipment share level indexes and reject missing elemental rows before use', () => {
    const item = { id: 1460311, lv: 4 }
    const row = tables.find('hero_interim', 30009)
    const missing = provider({
        accessory_main: tables.get('accessory_main').filter((x) => x.groupId !== 1460312 || x.level !== 5),
    })
    assert.throws(() => nextOrnamentLevel(missing, item), code(ErrorCode.OrnamentConfFail))
    assert.throws(() => trialOrnaments(missing, row), code(ErrorCode.OrnamentConfFail))
    const seen = new Map()
    const source = provider()
    source.get = (name) => {
        seen.set(name, (seen.get(name) ?? 0) + 1)
        return tables.get(name)
    }
    assert.equal(trialOrnaments(source, row).length, 5)
    assert.equal(nextOrnamentLevel(source, item).level, 5)
    assert.equal(nextOrnamentLevel(source, { id: 1460111, lv: 0 }).level, 1)
    assert.equal(seen.get('accessory_main'), 1)
    assert.equal(seen.get('accessory_level'), 1)
})

test('missing current attribute and entry definitions reject the temporary loadout before it can be accepted', () => {
    const row = tables.find('hero_interim', 624601),
        first = tables.find('accessory', 1467311)
    const mains = provider({
        accessory_main: tables
            .get('accessory_main')
            .filter((item) => !(item.groupId === first.mainAttr && item.level === 5)),
    })
    assert.throws(() => trialOrnaments(mains, row), code(ErrorCode.OrnamentConfFail))
    const quality = provider({ accessory_quality: tables.get('accessory_quality').filter((item) => item.id !== 1) })
    assert.throws(() => trialOrnaments(quality, row), code(ErrorCode.OrnamentConfFail))
    const entry = tables.get('accessory_skillEntry').find((item) => item.groupId === first.subAttr && item.star <= 1)
    assert(entry)
    const missingEntry = provider({
        skill_entry: tables
            .get('skill_entry')
            .filter((item) => !(item.skillEntryId === entry.skillId && item.skillLv === entry.skillLv)),
    })
    assert.throws(() => trialOrnaments(missingEntry, row), code(ErrorCode.GameConfig))
})
