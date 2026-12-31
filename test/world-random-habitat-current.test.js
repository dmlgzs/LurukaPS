import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { petModelFixture } from './pet-model-fixture.js'
import { makeNode, TaskGraphs } from '../src/tasks.js'
import { deliveryKey } from '../src/task-delivery.js'
import { refreshRandomHabitats } from '../src/world-random-habitats.js'

test('task completion publishes newly visible random habitats and fixes the first natural birth before reentry', () => {
    const f = petModelFixture('task-106022-live')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.player.basic_info.lv = 40
            const node = makeNode(new TaskGraphs(f.tables).get(106022), 11, s)
            s.tasks = [
                {
                    task_id: 106022,
                    nodes: [{ ...node, client_before: true, client_cond_after: [true], node_values: [1] }],
                    finish_nodes: [10],
                    reward_nodes: [],
                    start_time: 1,
                },
            ]
            s.taskEvents = { ...s.taskEvents, [deliveryKey(s, 106022, 11, 0)]: 1 }
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const request = { task_id: 106022, node_id: 11 }
        const advance = () => f.call('TaskClientAfter', request)
        const gated = f.tables
            .get('worldmap_100')
            .filter(
                (r) =>
                    r.appearCond === '12045#106022#11' && f.tables.find('world_spawner', r.spawnerId).objectType === 51,
            )
        assert.equal(gated.length, 11)
        const before = f.state()
        assert(gated.every((r) => !before.worldObjects['100:' + r.id]))
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (schema, data, ...args) {
                if (
                    schema === f.protocol.byId.get(9103).rsp &&
                    data.map_info?.objs?.some((x) => x.obj_id === gated[0].id)
                )
                    throw Error('task habitat rollback')
                return encode.call(this, schema, data, ...args)
            }
            assert.throws(advance, /task habitat rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const frames = advance()
        const objects = (packets) =>
            packets
                .filter((p) => p.id === 9103)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(9103).rsp, p.payload).map_info?.objs ?? [])
        const sent = objects(frames)
        const after = f.state()
        assert.equal(after.world.map_id, 100)
        for (const row of gated) {
            const group = sent.filter((o) => o.obj_id === row.id)
            assert.equal(group.length, 1)
            assert(group[0].active)
            assert(group[0].expand_data.random_battle_group.random_groups.length)
            assert.equal(after.worldObjects['100:' + row.id].claims.random_habitat.generation, 1)
        }
        const fixed = f.tables
            .get('worldmap_100')
            .filter(
                (r) =>
                    r.appearCond === '12045#106022#11' && f.tables.find('world_spawner', r.spawnerId).objectType === 50,
            )
        assert(fixed.some((row) => !before.wildBirths.maps[100][row.id] && after.wildBirths.maps[100][row.id]))
        assert(!objects(advance()).some((o) => gated.some((row) => row.id === o.obj_id)))
        assert.deepEqual(f.state().wildBirths, after.wildBirths)
    } finally {
        f.store.close()
    }
})

function enterFrillianDay(f) {
    const site = 6500182,
        id = String((3n << 56n) | BigInt(site)),
        position = new WorldObjectCatalog(f.tables).object(101, site).pos
    const second = f.game.clock() * 1000
    let ms = second + 125
    f.game.arenaClockMs = () => ms
    f.store.transact(f.session.id, 0, (s) => {
        qualifyCurrentCombatWorld(f.tables, s)
        s.world.weather = 1
    })
    f.call('EnterWorldMap', { map_id: 101, point_id: 10101 })
    f.call('MapLoadFinish')
    f.store.transact(f.session.id, 0, (s) => {
        s.world.pos = position
    })
    const hero = f.state().player.group_mgrs.find((x) => x.type === 1).groups[0].control
    return { id, hero, second, at: (time) => (ms = time) }
}

test('10784 replaces a day actor without carrying its shield, preview or same-second damage into the night', () => {
    const f = petModelFixture('night-change-actor')
    try {
        const { id, hero, second, at } = enterFrillianDay(f)
        const hit = (base, i) =>
            f.call('BattleInfoReduce', {
                base_time: String(base),
                uint64_dic: [hero, id],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -13, dmg_inc_id: i } }],
            })
        const inspect = (day_weather) => f.call('GetCatchPetInfo', { tar_id: [id], day_weather, reason: 2 })
        f.call('TryCreateWorldObj', { objs: [id] })
        f.call('ShieldInfo', { uuid: id, shield: [{ id: 123, val: 35 }] })
        inspect(1)
        const day = f.state()
        assert.equal(day.petCatchPreviews[id].config_id, 500470)
        assert.equal(day.combat.shields[id][0].val, 35)
        const ms = at(second + 875)
        f.call('DayWeatherSync', { weather: 16 })
        const night = f.state()
        assert.equal(night.petCatchPreviews[id], undefined)
        assert.equal(night.combat.shields?.[id], undefined)
        assert.equal(night.combat.enemyActivations[id].activatedAtMs, String(ms))
        assert.equal(enemyDefinition(f.tables, night, id).config_id, 310862)
        f.call('TryCreateWorldObj', { objs: [id] })
        inspect(16)
        assert.equal(f.state().petCatchPreviews[id].config_id, 500816)
        const max = enemyDefinition(f.tables, night, id).max_hp
        const hp = () => f.state().combat.entities[id]?.hp ?? max
        hit(second + 325, 11)
        assert.equal(hp(), max)
        hit(ms, 12)
        assert.equal(hp(), max - 13)
    } finally {
        f.store.close()
    }
})

test('10705 filters stale attribute and effect rows while keeping current operations in the same report', () => {
    const f = petModelFixture('habitat-late-effects')
    try {
        const { id, hero, second, at } = enterFrillianDay(f)
        let ms = at(second + 875)
        f.call('DayWeatherSync', { weather: 16 })
        f.call('TryCreateWorldObj', { objs: [id] })
        const effect = '9007199254740993',
            stale = '9007199254740994',
            oldCreator = '9007199254740995'
        const apply = (at, battle_info) =>
            f.call('BattleInfoReduce', {
                base_time: String(at),
                uint64_dic: [hero, id, effect, '199001011', stale, oldCreator],
                battle_info,
            })
        const attr = {
            attr_change: { uuid: id, attrButeInfos: [{ attrId: 222, attr_values: [{ attr_type: 6, value: 5000 }] }] },
        }
        const change = (uniqueId, offset, tar_id = '2', creator_id = '1') => ({
            element_info: {
                op: 1,
                tar_id,
                uniqueId,
                buff: {
                    cfg_id: 4,
                    attacker_id: creator_id,
                    executor_id: tar_id,
                    source_id: creator_id,
                    creator_id,
                    begin_time: String(offset),
                    from_type: 1,
                    from_params: 19900101,
                },
                verify_info: { source_type: 1, source_id: '1', op_time: String(offset), battle_index: '201' },
            },
        })
        apply(ms - 500, [attr, change('3', 0)])
        assert.equal(f.state().combat.entities[id]?.reported_attributes, undefined)
        assert.equal(f.state().combat.elements?.[effect], undefined)
        ms = at(ms + 25)
        apply(ms, [change('5', 26), change('6', 26, '1', '2'), attr, change('3', 25)])
        const combat = f.state().combat
        assert.equal(combat.elements[stale], undefined)
        assert.equal(combat.elements[oldCreator], undefined)
        assert.equal(combat.entities[id].reported_attributes[0].attrId, 222)
        assert.equal(combat.elements[effect].buff.cfg_id, 199001011)
        apply(ms, [{ element_info: { op: 2, tar_id: '2', uniqueId: '3', verify_info: { op_time: '26' } } }])
        assert(f.state().combat.elements[effect])
        apply(ms, [{ element_info: { op: 2, tar_id: '2', uniqueId: '3' } }])
        assert.equal(f.state().combat.elements[effect], undefined)
    } finally {
        f.store.close()
    }
})
test('daylight change retires affected skills, bullets, effects and leases once without touching all-day groups', () => {
    const tables = new Tables(configuration().tables),
        state = seedPlayer(tables, 1, 'habitat-retirement')
    qualifyCurrentCombatWorld(tables, state)
    const c = { tables, state, now: 1800000000, id: 1, randomInt: () => 0 }
    state.world.weather = 1
    refreshRandomHabitats(c, { initialize: true, sceneReset: true, publish: false })
    const actor = (obj, slot = 0) => String((3n << 56n) | (BigInt(slot) << 32n) | BigInt(obj))
    const first = actor(6101263),
        second = actor(6101244, 1),
        kept = actor(4500033)
    const rows = () => Object.fromEntries([first, second, kept].map((id) => [id, { unit_id: id }]))
    const battle = state.combat
    let scans = 0
    let skills = rows()
    Object.defineProperty(battle, 'skills', {
        get() {
            scans++
            return skills
        },
        set(next) {
            skills = next
        },
        configurable: true,
    })
    battle.bullets = rows()
    const perActor = [
        'shields',
        'serverBreaks',
        'serverBreakCounts',
        'serverBreakLocks',
        'breakValues',
        'breakCombines',
        'energyRemainders',
        'energyNaturalRemainders',
        'monsterScenes',
    ]
    for (const field of perActor) battle[field] = Object.freeze(rows())
    battle.skillEffects = { old: { uuid: first }, kept: { uuid: kept } }
    state.petCatchPreviews = { [first]: { map_id: 100 }, [second]: { map_id: 101 }, [kept]: { map_id: 100 } }
    battle.elements = { a: { tar_id: first }, b: { tar_id: kept, buff: { creator_id: second } }, c: { tar_id: kept } }
    state.worldObjectAoi = {
        scene: { map_id: 100 },
        agents: Object.fromEntries([first, second, kept].map((id) => [id, { active: true }])),
    }
    state.world.weather = 16
    refreshRandomHabitats(c, { publish: false })
    assert.equal(scans, 1)
    assert.deepEqual(Object.keys(skills), [kept])
    assert.deepEqual(Object.keys(battle.bullets), [kept])
    for (const field of perActor) assert.deepEqual(Object.keys(battle[field]), [kept], field)
    assert.deepEqual(battle.skillEffects, { kept: { uuid: kept } })
    assert.deepEqual(Object.keys(state.petCatchPreviews), [second, kept])
    assert.deepEqual(battle.elements, { c: { tar_id: kept } })
    const agents = state.worldObjectAoi.agents
    assert.deepEqual([agents[first].active, agents[second].active, agents[kept].active], [false, false, true])
})

test('current random habitats declare real groups once, preserve unchanged death, follow locked day/night and condition changes, and roll back publication', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'current-random-habitat-')),
        filename = path.join(directory, 'private.sqlite'),
        config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        draws = []
    let store, game, session, sequence
    const open = () => {
        store = new Store(filename)
        game = new Game(protocol, store, tables, {
            clock: () => 1800000000,
            rng: (max) => {
                draws.push(max)
                return 0
            },
        })
        session = {}
        sequence = 1
    }
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, request) })
    }
    const login = () => call('EnterGame', { open_id: 'current-random-habitat-model' })
    const state = () => store.load(session.id).state
    const record = (id) => state().worldObjects['100:' + id]
    const data = (id) => record(id).expand_data.random_battle_group
    const uid = (object, slot = 0) => ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(object)).toString()
    const decode = (packets, name) => {
        const entry = protocol.byName.get(name),
            packet = packets.find((p) => p.id === entry.id)
        assert(packet, name + ' response missing')
        return protocol.decode(entry.rsp, packet.payload)
    }
    const snapshot = () => ({
        state: structuredClone(state()),
        sql: store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        pending: structuredClone([...store.pending]),
        cache: structuredClone(session.syncCache),
    })
    const changedObject = (packets, objectId) =>
        packets
            .flatMap((packet) =>
                packet.id === protocol.byName.get('CSProtoWorldMapSync').id
                    ? (protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload).map_info?.objs ?? [])
                    : [],
            )
            .find((row) => row.obj_id === objectId)
    try {
        open()
        login()
        store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(tables, s))
        const entry = call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const ordinaryId = 4500033,
            ordinary = changedObject(entry, ordinaryId)
        assert(ordinary?.expand_data.random_battle_group)
        assert.equal(Object.hasOwn(ordinary, 'claims'), false)
        assert.equal(data(ordinaryId).record_group_id, 5151)
        assert.deepEqual(data(ordinaryId).world_indexes, [0, 1, 2])
        assert.equal(decode(entry, 'CSProtoDayWeatherSync').weather, state().world.weather)
        assert.equal(decode(call('MapLoadFinish'), 'CSProtoDayWeatherSync').weather, state().world.weather)
        const definition = enemyDefinition(tables, state(), uid(ordinaryId))
        assert.equal(definition.pack_id, 310002)
        const born = call('TryCreateWorldObj', { objs: [uid(ordinaryId)] })
        const hpIndex = born.findIndex((p) => p.id === protocol.byName.get('CSProtoObjBattleInfoSync').id),
            appearIndex = born.findIndex((p) => p.id === protocol.byName.get('SCProtoObjAppearNtf').id)
        assert(hpIndex >= 0 && appearIndex > hpIndex)
        assert.equal(
            decode(born, 'CSProtoObjBattleInfoSync').infos.find((r) => r.uuid === uid(ordinaryId)).hp,
            definition.max_hp,
        )
        const originalChoices = structuredClone(data(ordinaryId).random_groups),
            drawCount = draws.length
        const reading = snapshot()
        call('ClientQueryObjInfo', { obj_id: [ordinaryId] })
        assert.deepEqual(snapshot(), reading)
        assert.equal(draws.length, drawCount)

        store.transact(session.id, 0, (s) => {
            // Explicit accepted-death checkpoint only for preservation; this
            // does not claim to simulate a kill or grant kill progress/rewards.
            s.combat.entities[uid(ordinaryId)] = {
                uuid: uid(ordinaryId),
                ...definition,
                hp: 0,
                sp: 0,
                alive_state: 1,
                updated_at: 1800000000,
            }
        })
        const deathGeneration = record(ordinaryId).claims.random_habitat.generation
        const habitats = () =>
            Object.entries(state().worldObjects).filter(
                ([key, row]) => key.startsWith('100:') && row.claims?.random_habitat,
            )
        const morning = habitats()
        assert(morning.length > 0)
        const noon = call('DayWeatherSync', { weather: 2 })
        assert.equal(state().world.weather, 2)
        assert.deepEqual(habitats(), morning)
        assert.equal(state().combat.entities[uid(ordinaryId)].hp, 0)
        assert.equal(record(ordinaryId).claims.random_habitat.generation, deathGeneration)
        assert.equal(
            changedObject(noon, ordinaryId),
            undefined,
            'private period bookkeeping must not replay an unchanged whole group',
        )
        assert.deepEqual(data(ordinaryId).random_groups, originalChoices)

        const candidates = Object.entries(state().worldObjects).filter(
            ([key, row]) => key.startsWith('100:') && row.claims?.random_habitat,
        )
        const timed = candidates.find(([, row]) => {
            const g = row.expand_data.random_battle_group.random_groups
            return g.length === 1 && g[0].type === 1 && g[0].group_id
        })?.[1]
        const dayOnly = candidates.find(([, row]) => {
            const g = row.expand_data.random_battle_group.random_groups
            return row !== timed && g.length === 1 && g[0].type === 1 && g[0].group_id
        })?.[1]
        assert(timed && dayOnly, 'current eligible data must provide the required time models')
        const timedId = timed.obj_id,
            dayId = data(timedId).random_groups.find((g) => g.type === 1).group_id,
            nightId = data(timedId).random_groups.find((g) => g.type === 2)?.group_id ?? 0
        const point = new WorldObjectCatalog(tables).object(100, timedId).pos
        store.transact(session.id, 0, (s) => {
            s.world.pos = point
        })
        call('TryCreateWorldObj', { objs: [uid(timedId)] })
        call('MonsterSceneChange', { infos: [{ tar_id: uid(timedId), scene: 3 }] })
        const lockedGeneration = record(timedId).claims.random_habitat.generation
        call('DayWeatherSync', { weather: 16 })
        assert.equal(
            data(timedId).record_group_id,
            dayId,
            'a current BattlePerform scope holds its accepted time group',
        )
        assert.equal(record(timedId).claims.random_habitat.generation, lockedGeneration)
        assert.equal(data(dayOnly.obj_id).record_group_id, 0)
        assert.deepEqual(
            decode(call('TryCreateWorldObj', { objs: [uid(dayOnly.obj_id)] }), 'CSProtoTryCreateWorldObj').objs,
            [],
        )
        const emptyProbe = snapshot()
        assert.equal(
            decode(
                call('KiboCatchProbability', { cardId: 1000001, objId: uid(dayOnly.obj_id) }),
                'CSProtoKiboCatchProbability',
            ).probability,
            0,
        )
        assert.deepEqual(snapshot(), emptyProbe)

        call('MonsterSceneChange', { infos: [{ tar_id: uid(timedId), scene: 2 }] })
        const nightBorn = call('TryCreateWorldObj', { objs: [uid(timedId)] })
        assert.equal(data(timedId).record_group_id, nightId)
        assert.equal(record(timedId).claims.random_habitat.generation, lockedGeneration + 1)
        assert(changedObject(nightBorn, timedId))
        assert.equal(
            state().combat.entities[uid(ordinaryId)].hp,
            0,
            'another habitat switching must preserve this unchanged death',
        )
        const beforeFault = snapshot(),
            encode = protocol.encode.bind(protocol),
            mapRsp = protocol.byName.get('CSProtoWorldMapSync').rsp
        protocol.encode = (name, value) => {
            if (name === mapRsp && value.cmd === 38 && value.map_info?.objs?.some((r) => r.obj_id === timedId))
                throw Error('random-habitat-publish-codec')
            return encode(name, value)
        }
        assert.throws(() => call('DayWeatherSync', { weather: 1 }), /random-habitat-publish-codec/)
        assert.deepEqual(snapshot(), beforeFault)
        protocol.encode = encode
        call('DayWeatherSync', { weather: 1 })
        assert.equal(data(timedId).record_group_id, dayId)
        assert.equal(data(dayOnly.obj_id).record_group_id > 0, true)

        const beforeSwitch = record(ordinaryId).claims.random_habitat.generation
        store.transact(session.id, 0, (s) => {
            // Current condition400201 completion is a qualified branch input,
            // not a replay of that task or fabricated task rewards.
            s.taskRecords.push({ task_id: 400201, count: 1, time: 1800000000 })
        })
        call('DayWeatherSync', { weather: 1 })
        assert.equal(data(ordinaryId).record_group_id, 5113)
        assert.equal(record(ordinaryId).claims.random_habitat.generation, beforeSwitch + 1)
        const choices = structuredClone(data(ordinaryId).random_groups),
            generation = record(ordinaryId).claims.random_habitat.generation,
            finalDefinition = enemyDefinition(tables, state(), uid(ordinaryId))
        call('TryCreateWorldObj', { objs: [uid(ordinaryId)] })
        store.transact(session.id, 0, (s) => {
            s.combat.entities[uid(ordinaryId)] = {
                uuid: uid(ordinaryId),
                ...finalDefinition,
                hp: 0,
                sp: 0,
                alive_state: 1,
                updated_at: 1800000000,
            }
        })
        store.close()
        store = undefined
        open()
        login()
        const beforeReentryDraws = draws.length
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        assert.equal(draws.length, beforeReentryDraws)
        assert.deepEqual(data(ordinaryId).random_groups, choices)
        assert.equal(record(ordinaryId).claims.random_habitat.generation, generation)
        assert.equal(state().combat.entities[uid(ordinaryId)].hp, 0)
    } finally {
        store?.close()
        assert.equal(path.dirname(directory), os.tmpdir())
        assert(path.basename(directory).startsWith('current-random-habitat-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
