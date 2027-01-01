import assert from 'node:assert/strict'
import test from 'node:test'
import { syncBattle } from '../src/battle.js'
import { applyEnemyPresentations, rememberCombatEnemyPresentation } from '../src/combat-enemy-lifecycle.js'
import { configuration } from '../src/config.js'
import { readDraftField } from '../src/dirty-rows.js'
import { Game } from '../src/game.js'
import { equippedOrnaments } from '../src/hero-equipment.js'
import { repairMainHeroType } from '../src/main-hero.js'
import { permanentPets } from '../src/pet-state-achievements.js'
import { freezeData } from '../src/plain-data.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { queryDraft } from '../src/query-draft.js'
import { savedWorldObjectSnapshot } from '../src/saved-world-objects.js'
import { Store } from '../src/store.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    now = 1797359061,
    rsp = (name) => protocol.byName.get(name).rsp

async function player(t) {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, { clock: () => now, arenaClockMs: () => now * 1000 }),
        session = { token: '0'.repeat(48) }
    t.after(() => store.close())
    let seq = 1
    for (const name of ['Login', 'EnterGame']) {
        const entry = protocol.byName.get('CSProto' + name)
        await game.dispatch(session, {
            id: entry.id,
            seq: seq++,
            payload: protocol.encode(entry.req, { open_id: 'scene' }),
        })
    }
    return structuredClone(store.load(session.id).state)
}

test('hero attributes are calculated again whenever one of their sources changed', async (t) => {
    const base = await player(t),
        hero = base.player.heros_info.heros[0],
        soul = base.player.soulessence_infos.soulessences.find((row) => row.guid === hero.wguid),
        accessory = tables.get('accessory')[0],
        ornament = {
            guid: 9001,
            id: accessory.id,
            lv: 0,
            wear_hero: hero.guid,
            infos: [{ key: 2001, val: 5 }],
        }
    const wear = (state, change) => {
        state.ornaments = [{ ...structuredClone(ornament), ...change }]
        state.player.heros_info.heros[0].oguid = [ornament.guid]
    }
    const totem = tables.get('home_totem').find((row) => row.lv === 1 && row.battle_info),
        build = (level) => ({
            guid: 77,
            build_id: totem.build_id,
            build_type: 65,
            build_level: level,
            status: 1,
            locate: { x: 1 },
        }),
        totems = (level) => (state) => (state.home = { ...state.home, builds: [build(level)], storedBuilds: [] })
    const changes = [
        () => {},
        () => {},
        totems(1),
        totems(2),
        (state) => (state.player.heros_info.heros[0].hero_lv = 20),
        (state) => wear(state),
        (state) => wear(state, { infos: [{ key: 2001, val: 6 }] }),
        (state) => {
            if (soul) state.player.soulessence_infos.soulessences.find((row) => row.guid === soul.guid).lv = 10
        },
    ]
    // Only what a change touched is replaced, as in an accepted player.
    const accepted = freezeData(structuredClone(base)),
        seen = new Set()
    for (const change of changes)
        for (let again = 0; again < 2; again++) {
            const edited = structuredClone(base)
            change(edited)
            const next = { ...accepted, player: { ...accepted.player } }
            if (change.toString().includes('soulessence'))
                next.player.soulessence_infos = freezeData(edited.player.soulessence_infos)
            else if (edited.ornaments?.[0]?.guid === ornament.guid) {
                next.ornaments = freezeData(edited.ornaments)
                next.player.heros_info = freezeData(edited.player.heros_info)
            } else if (edited.home?.builds?.[0]?.guid === 77) next.home = freezeData(edited.home)
            else if (change !== changes[0]) next.player.heros_info = freezeData(edited.player.heros_info)
            const run = (shared) => {
                const state = queryDraft(shared ? next : structuredClone(next), true, true).state,
                    sent = [],
                    push = (name, value) => sent.push([name, protocol.encode(rsp(name), value).toString('hex')])
                syncBattle({ tables, state, now, push, pushBefore: push, protocol: shared ? protocol : undefined })
                return sent
            }
            const first = run(true)
            assert.deepEqual(run(true), first, 'the kept attributes')
            assert.deepEqual(run(false), first, String(change))
            seen.add(first[0][1])
        }
    assert.ok(seen.size >= 6, `only ${seen.size} different results`)
})

test('ornaments are found in a sealed and in an edited list alike', () => {
    const hero = { guid: '5', oguid: [2, 0, 3, 4] },
        ornaments = [
            { guid: 2, wear_hero: '6' },
            { guid: 2, wear_hero: '5' },
            { guid: 3, wear_hero: '5' },
            { guid: 4, wear_hero: '6' },
        ],
        plain = equippedOrnaments({ ornaments }, hero)
    assert.deepEqual(plain, [ornaments[1], ornaments[2], undefined])
    assert.deepEqual(equippedOrnaments({ ornaments: freezeData(structuredClone(ornaments)) }, hero), plain)
    assert.deepEqual(equippedOrnaments({}, { guid: '5' }), [])
})

test('enemies remembered together are stored like enemies remembered one by one', () => {
    const uid = (object, slot) => ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(object)).toString(),
        actors = Array.from({ length: 20 }, (_, i) => [uid(700 + (i >> 1), i & 1), 40 + i]),
        fresh = () => ({
            combat: { map_id: 100, runtimeEpoch: 3 },
            combatEnemyPresentations: {
                100: {
                    [actors[4][0]]: { runtimeEpoch: 2, pack_id: 1 },
                    [actors[5][0]]: { runtimeEpoch: 3, pack_id: 45 },
                },
                200: { [uid(1, 0)]: { runtimeEpoch: 1, pack_id: 9 } },
            },
        }),
        single = fresh(),
        together = fresh(),
        batch = {}
    for (const [id, pack] of actors) {
        rememberCombatEnemyPresentation(single, id, pack)
        rememberCombatEnemyPresentation(together, id, pack, batch)
    }
    assert.ok(!Object.hasOwn(batch, actors[5][0]), 'an unchanged one is not written again')
    applyEnemyPresentations(together, batch)
    assert.equal(JSON.stringify(together), JSON.stringify(single))
    applyEnemyPresentations(together, {})
    assert.equal(JSON.stringify(together), JSON.stringify(single))
})

test('checking the main hero copies nothing unless a type is wrong', async (t) => {
    const saved = await player(t)
    repairMainHeroType(tables, saved)
    const base = freezeData(saved),
        draft = queryDraft(base, true, true)
    assert.equal(repairMainHeroType(tables, draft.state), false)
    assert.equal(
        readDraftField(readDraftField(draft.state.player, 'heros_info'), 'heros'),
        base.player.heros_info.heros,
    )
    const wrong = structuredClone(base)
    for (const hero of wrong.player.heros_info.heros) hero.type = 0
    const repaired = queryDraft(freezeData(wrong), true, true).state
    assert.equal(repairMainHeroType(tables, repaired), true)
    assert.equal(repaired.player.heros_info.heros.filter((hero) => hero.type === 1).length, 1)
    assert.ok(
        wrong.player.heros_info.heros.every((hero) => hero.type === 0),
        'the accepted player stays as it was',
    )
})

test('9103 visits the saved map once and still validates dynamic entries', () => {
    const dynamic = {
        obj_id: 19000001,
        expand_data: { dynamic_obj: { spawner_id: 753014 } },
        pos: { x: -16001, y: 0, z: -16000 },
        claims: { private: true },
    }
    let scans = 0
    const worldObjects = new Proxy(
        { '100:19000001': dynamic, '101:19000002': { obj_id: 0, expand_data: { dynamic_obj: {} } } },
        {
            ownKeys(target) {
                scans++
                return Reflect.ownKeys(target)
            },
        },
    )
    const read = () => savedWorldObjectSnapshot(tables, { worldObjects }, 100)
    const rows = read()
    assert.equal(scans, 1)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].obj_id, dynamic.obj_id)
    assert(!Object.hasOwn(rows[0], 'claims'))
    assert.equal(dynamic.claims.private, true)
    dynamic.pos.x = NaN
    assert.throws(read, /position is malformed/)
})

test('a map snapshot lists its own objects in order without private claims', () => {
    const map = 100,
        rows = tables
            .get('worldmap_' + map)
            .filter((row) => row.cityId === map)
            .slice(0, 3),
        objects = Object.fromEntries([
            [`${map}:${rows[1].id}`, { obj_id: rows[1].id, active: true }],
            [`1${map}:${rows[0].id}`, { obj_id: rows[0].id }],
            [`${map}:${rows[0].id}`, { obj_id: rows[0].id, claims: { secret: 1 }, complete: true }],
            [`${map}:${rows[2].id}`, freezeData({ obj_id: rows[2].id, claims: { secret: 1 } })],
        ]),
        expected = [
            { obj_id: rows[1].id, active: true },
            { obj_id: rows[0].id, complete: true },
            { obj_id: rows[2].id },
        ]
    for (const worldObjects of [objects, freezeData(structuredClone(objects))])
        assert.deepEqual(savedWorldObjectSnapshot(tables, { world: { map_id: map }, worldObjects }, map), expected)
})

test('the roster behind pet achievements follows the pets, the owner and the tables', async (t) => {
    const base = await player(t),
        owner = base.player.basic_info.id,
        guid = (serial) => ((2n << 56n) | (BigInt(owner) << 24n) | BigInt(serial)).toString(),
        list = (pets) => ({ player: { basic_info: { id: owner } }, pets: freezeData(pets) }),
        real = base.pets.find((pet) => pet.type === 1),
        config_id = real?.config_id ?? tables.get('pet')[0].id,
        first = list([{ guid: real?.guid ?? guid(1), type: 1, config_id }]),
        known = permanentPets(tables, first, new Map())
    assert.equal(permanentPets(tables, first, new Map()), known)
    assert.equal(permanentPets(tables, list([]), new Map()).size, 0)
    const other = { ...first, player: { basic_info: { id: owner + 1 } } }
    assert.equal(permanentPets(tables, other, new Map()).size, 0)
    assert.deepEqual(permanentPets(tables, structuredClone(first), new Map()), known)
})
