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
import { enemyDefinition } from '../src/enemy-state.js'
import { grantRewards } from '../src/rewards.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'

const config = configuration()
const protocol = new Protocol(config.base)
const saturday = Date.UTC(2027, 0, 16, 4) / 1000
const AREA = 1005,
    ACTIVITY = 230001,
    POINT = 400105

// The 1.0 export ships the area tables empty. Supply one area made of its own
// enemies; a 1.1 export runs unchanged.
function areaTables() {
    const tables = new Tables(config.tables)
    if (tables.get('kibo_area').length) return tables
    const add = (name, ...rows) => {
        const ids = new Set(rows.map((row) => row.id))
        tables.cache.set(name, [...tables.get(name).filter((row) => !ids.has(row.id)), ...rows])
    }
    const packOf = (enemyId) => tables.get('enemy_pack').find((row) => row.enemyId === enemyId && row.ECampType === 1)
    const packs = [310365, 310366].map(packOf)
    const group = tables.get('world_enemy_group').find((row) => Number(row.enemyList) === packs[0].id)
    const spawner = tables.get('world_spawner').find((row) => row.objectType === 50)
    add('enemy_pack', ...packs.map((row, i) => ({ ...row, id: 601000011 + i, levelPolicy: 2, levelParameter: 15 })))
    add(
        'world_enemy_group',
        ...packs.map((_, i) => ({ ...group, id: 60012 + i, enemyList: String(601000011 + i), displayCount: 1 })),
    )
    add(
        'world_spawner',
        ...[500, 50].map((objectType, i) => ({
            ...spawner,
            id: 99200 + i,
            objectType,
            spawnerReborn: '',
            blueprint: 0,
            fsm: 0,
        })),
    )
    const center = '391.414|240.371|1446.611'
    add('world_reborn_pos', {
        id: POINT,
        groupId: 4001,
        sceneId: 101,
        position: center,
        worldDiffRule: '1#400101006',
        extraConfig: 'displaySlots#2',
    })
    add('world_reborn_action', { id: 400101006, actionList: '1000#99200#1005' })
    add('kibo_area', {
        id: AREA,
        enemyGroups: '60012|60013',
        radius: 30,
        initEnemyCount: 10,
        MiniEnemyCount: 5,
        RelienishEnemyCount: 1,
        kiboNumLimit: 100,
        spawnerID: 99201,
    })
    add('kibo_area_rule', {
        id: 100006,
        kiboAreaId: '1005',
        mainKiboId: 500293,
        mainKiboProbKey: 106,
        itemId: 0,
        duration: 0,
    })
    add('kibo_area_prob', {
        id: 106,
        kiboAreaProbStep: '0|561|250000',
        kiboAreaProbStepNum: '33|69|-1',
        kiboSpecialType: 2,
        kiboAreaProbStepType: 0,
        kiboSpecialProbLimit: 85,
        kiboSpecialNumLimit: 1,
    })
    add('kibo_area_generator', { id: 100006, timelimit: '110009', ruleIdSet: '100006#1', selectedCount: 1 })
    add('game_events_kiboarea', { id: 1100102, groupid: ACTIVITY, kiboAreaId: AREA, timelimit: 110009 })
    add('game_events', { id: ACTIVITY, type: 230, systemId: ACTIVITY, conditionS: '2554#101#1', timelimit: 0 })
    add('game_events_reward', {
        ...tables.get('game_events_reward')[0],
        id: 230001001,
        groupId: ACTIVITY,
        showType: 0,
        reward: '3#1760000#1',
        dropId: '',
        finishCondition: '13128|230001|2|1',
        para: 1,
    })
    add('system_unlock', { ...tables.find('system_unlock', 511), unlockCondi: '2004#1' })
    return tables
}
function harness(t, tables, start = saturday) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mass-kibo-')),
        file = path.join(dir, 'player.sqlite')
    let now = start,
        seq = 1,
        damage = 0,
        session = {},
        store = new Store(file),
        game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0 })
    t.after(() => {
        store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: entry.id,
            seq: seq++,
            payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
        })
    }
    const f = {
        call,
        tick: () => game.tick(session.id, session) ?? [],
        state: () => store.load(session.id).state,
        edit: (fn) => store.transact(session.id, 0, fn),
        advance: (seconds) => (now += seconds),
        read: (packets, id) =>
            packets.filter((p) => p.id === id).map((p) => protocol.decode(protocol.byId.get(id).rsp, p.payload)),
        login: () => {
            session = {}
            return call('EnterGame', { open_id: 'mass-kibo' })
        },
        enter: () => [...call('EnterWorldMap', { map_id: 101, point_id: 0 }), ...call('MapLoadFinish')],
        reopen() {
            store.close()
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0 })
        },
    }
    f.round = () => f.state().massKibo?.rounds[AREA]
    f.actor = (id) => ((3n << 56n) | BigInt(id)).toString()
    f.hero = () => {
        const m = f.state().player.group_mgrs.find((row) => row.type === 1)
        return m.groups.find((row) => row.id === m.cur_group).control
    }
    f.approach = (id) => {
        const { pos } = f.state().worldObjects['101:' + id]
        call('StateUpdate', { move_msg: { map_id: 101, move: [{ uuid: f.hero(), info: { pos, angle: 0 } }] } })
        call('TryCreateWorldObj', { objs: [f.actor(id)] })
    }
    f.kill = (id) => {
        f.approach(id)
        now++
        return call('BattleInfoReduce', {
            base_time: String(now * 1000),
            uint64_dic: [f.hero(), f.actor(id)],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -enemyDefinition(tables, f.state(), f.actor(id)).max_hp,
                        dmg_inc_id: ++damage,
                        verify_info: { op_time: '0' },
                    },
                },
            ],
        })
    }
    f.capture = (id) => {
        f.approach(id)
        f.edit((s) => grantRewards(tables, s, [{ itemtype: 3, itemid: 1000001, itemnum: 1 }]))
        call('GetCatchPetInfo', { tar_id: [f.actor(id)], day_weather: f.state().world.weather })
        const [card] = f.read(
            call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '1' }),
            protocol.byName.get('CSProtoCatchPetCard').id,
        )
        return call('CatchPet', { tar_id: f.actor(id), item_id: 1000001, catch_key: card.catch_key })
    }
    f.start = () => {
        f.login()
        f.edit((s) => {
            qualifyCurrentCombatWorld(tables, s)
            s.player.basic_info.lv = 60
            fundCurrentCombatActors(tables, s)
        })
        f.enter()
    }
    return f
}
const open = (f) => {
    const [request] = f.read(f.tick(), 9184)
    return f.call('MassKiboUsedPosRes', { req_key: request.req_key, used_pos_list: [] })
}

test('a weekend area waits for its point, refills below five and counts catches', (t) => {
    const f = harness(t, areaTables())
    f.start()
    const [request] = f.read(f.tick(), 9184)
    assert(request.req_key > 0)
    assert.deepEqual(f.read(f.tick(), 9184), [], 'one question at a time')
    f.call('MassKiboUsedPosRes', { req_key: request.req_key, used_pos_list: [POINT] })
    assert.equal(f.round(), undefined, 'a task occupies the point')
    f.advance(30)
    const packets = open(f)
    const [opened] = f.read(packets, 9181),
        [objects] = f.read(packets, 9198)
    assert.equal(opened.records[0].area_id, AREA)
    assert.equal(opened.records[0].reborn_pos_id, POINT)
    assert.equal(opened.records[0].kibo_objects.length, 10)
    assert.equal(opened.records[0].progress.generated_count, 10)
    assert.equal(objects.objs.length, 11)
    assert.deepEqual(
        new Set(objects.objs.map((o) => o.expand_data.dynamic_obj.source_type)),
        new Set(
            ['DOST_MASS_KIBO_CIRCLE', 'DOST_MASS_KIBO', 2, 4].filter(
                (v) => typeof v === typeof objects.objs[0].expand_data.dynamic_obj.source_type,
            ),
        ),
    )
    assert(packets.findIndex((p) => p.id === 9181) < packets.findIndex((p) => p.id === 9198))

    const ids = Object.keys(f.round().objects)
    const caught = f.capture(ids[0])
    assert.equal(f.read(caught, 10714)[0].success, true)
    assert.equal(f.read(caught, 9181)[0].records[0].progress.caught_count, 1)
    const done = f.call('CatchPetPlayOver', { tar_id: f.actor(ids[0]) })
    assert.equal(f.read(done, 9103)[0].map_info.objs[0].active, false)
    for (const id of ids.slice(1, 6)) {
        const dead = f.kill(id)
        assert.equal(f.read(dead, 9103)[0].map_info.objs[0].obj_id, Number(id))
        assert(f.read(dead, 9181).length)
    }
    assert.equal(f.round().caught, 1, 'a kill is not a catch')
    assert.equal(Object.keys(f.round().objects).length, 4)
    assert.deepEqual(f.read(f.tick(), 9198), [], 'the last one is still leaving')
    f.advance(3)
    const refill = f.read(f.tick(), 9198)
    assert.equal(refill[0].objs.length, 6)
    assert.equal(f.round().generated, 11)
    assert.deepEqual(f.read(f.tick(), 9198), [])
    assert.equal(
        Object.keys(f.state().worldObjects).filter((key) => f.state().worldObjects[key].claims?.massKibo).length,
        6,
    )

    f.reopen()
    const login = f.login()
    assert.equal(f.read(login, 9180)[0].records[0].kibo_objects.length, 5)
    const time = f
        .read(login, protocol.byName.get('CSProtoSyncCommonTimeConf').id)
        .flatMap((p) => p.data_list)
        .find((row) => row.time_id === 110009)
    assert.deepEqual([time.start_time, time.end_time].map(Number), [saturday - 8 * 3600, saturday + 40 * 3600])
    const entry = f.enter()
    const map = f.read(entry, 9103)[0].map_info.objs.filter((o) => o.expand_data?.dynamic_obj?.area_id === AREA)
    assert.equal(map.length, 6)
    assert(entry.findIndex((p) => p.id === 9103) < entry.findIndex((p) => p.id === 9180))
})

test('the guaranteed special reaches 13128 once and a day change starts a new round', (t) => {
    const f = harness(t, areaTables())
    f.start()
    open(f)
    f.edit((s) => {
        const round = s.massKibo.rounds[AREA]
        round.caught = 85
    })
    for (const id of Object.keys(f.round().objects).slice(0, 6)) f.kill(id)
    f.advance(3)
    const [spawned] = f.read(f.tick(), 9198)
    const special = spawned.objs.filter((o) => o.expand_data.battle_group?.special_type)
    assert.equal(special.length, 1)
    assert.equal(special[0].expand_data.battle_group.special_type, 2)
    assert.equal(special[0].expand_data.dynamic_obj.expand_id, 60012)
    const before = f.state().pets.length
    const packets = f.capture(special[0].obj_id)
    assert.equal(f.state().pets.length, before + 1)
    assert.equal(f.state().pets.at(-1).special, 2)
    assert.deepEqual(
        [f.round().special_generated, f.round().special_caught, f.state().massKibo.specials[ACTIVITY][2]],
        [1, 1, 1],
    )
    const activity = f
        .read(packets, 10400)
        .flatMap((p) => p.activitys)
        .findLast((row) => row.id === ACTIVITY)
    assert.equal(activity.rewards.find((row) => row.id === 230001001).state, 1)
    f.call('CatchPetPlayOver', { tar_id: f.actor(special[0].obj_id) })
    f.call('ActivityReward', { activity_id: ACTIVITY, reward_id_list: [230001001] })
    f.advance(3)
    f.tick()
    assert.equal(f.round().special_generated, 1, 'one special per round')

    f.edit((s) => void (s.massKibo.rounds[AREA].generated = 100))
    f.kill(Object.keys(f.round().objects)[0])
    f.advance(3)
    assert.deepEqual(f.read(f.tick(), 9198), [], 'the round limit ends refills')

    f.advance(16 * 3600)
    f.login()
    f.enter()
    const cycle = f.round()
    assert.equal(cycle.ended, true)
    open(f)
    assert.deepEqual([f.round().generated, f.round().caught, f.round().total], [10, 0, 1])
    f.advance(2 * 86400)
    const closing = f.tick()
    assert.equal(f.read(closing, 9182)[0].records[0].area_id, AREA)
    assert.equal(f.round().ended, true)
    assert.equal(Object.values(f.state().worldObjects).filter((row) => row.claims?.massKibo).length, 0)
    assert.deepEqual(f.read(f.tick(), 9184), [], 'the weekend is over')
})

test('exports without area rows stay silent', (t) => {
    const tables = new Tables(config.tables)
    if (tables.get('kibo_area').length) return t.skip('this export has areas')
    const f = harness(t, tables)
    f.start()
    const sent = [...f.tick(), ...f.login(), ...f.enter()].map((p) => p.id)
    assert(!sent.some((id) => id >= 9180 && id <= 9185))
    assert.equal(f.state().massKibo, undefined)
})
