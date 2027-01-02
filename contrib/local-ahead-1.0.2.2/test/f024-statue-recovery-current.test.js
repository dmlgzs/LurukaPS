import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, acceptTask } from '../src/tasks.js'
import { group } from '../src/handlers/common.js'
import { heroBattleLimits, heroModules, petModules } from '../src/battle.js'

// F024: 星脉神像（世界传送点）登记与治疗契约。
//   [登记] 9133 激活 → world.points 持久化 → 登录回放 9105；重复激活幂等；条件未达成拒绝。
//   [治疗] 9102 type3 → 10009 恢复队伍 HP/死亡，保留 SP，不动后台角色与奇波 SP。
//   [治疗] 友好奇波生命账本与救援/终结标记必须同步恢复（防止客户端仍显示死亡）。
//   [反向] 满血再治疗不改变状态；普通对象奖励不触发神像恢复（由 birth-point 证据覆盖）。
// 沙盒 starter 只用于取得完整队伍/奇波，测试开始时清空默认解锁点位。

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    now = 1800000000

function fixture(name) {
    const store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, {
            starterProfile: 'sandbox',
            clock: () => now,
            arenaClockMs: () => now * 1000,
        })
    let seq = 1
    const frame = (name, data = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return {
            id: entry.id,
            seq: seq++,
            payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
        }
    }
    const call = (name, data = {}, target = session) => game.dispatch(target, frame(name, data))
    const state = () => store.load(session.id).state
    const edit = (fn) => store.transact(session.id, 0, fn)
    call('EnterGame', { open_id: 'f024-statue-' + name })
    return { store, session, game, call, state, edit }
}

function statueSource(map = 100, objectId = 200128) {
    const row = tables.find(`worldmap_${map}`, objectId)
    const spawner = tables.find('world_spawner', row.spawnerId)
    const actionId = spawner.objectType === 21 ? 13 : 136
    const action = tables.get('world_interact').find((value) => value.interactAction === actionId)
    const xyz = row.position.split('|').map(Number)
    const pos = Object.fromEntries(['x', 'y', 'z'].map((axis, index) => [axis, Math.round(xyz[index] * 100)]))
    return {
        row,
        spawner,
        pos,
        action,
        request: {
            objs: [
                {
                    obj: { obj_id: row.id, complete: true, state_data: {}, pos },
                    pos,
                    interact_id: action.id,
                    interact_type: 0,
                    tool_type: 0,
                    tool_cfg_id: 0,
                    element_id: 0,
                    drop_type: 0,
                },
            ],
        },
    }
}

function prepareWorld(f, { taskDone = true } = {}) {
    const source = statueSource()
    f.edit((draft) => {
        draft.world.map_id = 100
        draft.world.pos = source.pos
        draft.world.points = []
        draft.tasks = []
        const task = acceptTask(new TaskGraphs(tables).get(106010), draft, now)
        task.finish_nodes = taskDone ? [185] : []
    })
    return source
}

function activate(f, source) {
    return f.call('WorldObjInteract', source.request)
}

function decodeInfos(f, packets) {
    return packets
        .filter((packet) => packet.id === 10009)
        .flatMap((packet) => protocol.decode(protocol.byId.get(10009).rsp, packet.payload).infos ?? [])
}

test('[登记] 主神像激活后点位持久化，重复激活不重复发放，登录进入地图回放 9105', () => {
    const f = fixture('activate')
    try {
        const source = prepareWorld(f)
        const packets = activate(f, source)
        const s = f.state()
        const record = s.worldObjects['100:200128']
        assert.deepEqual(s.world.points, [10050])
        assert.equal(record.complete, true)
        assert.equal(record.active, true)
        assert.equal(record.claims.complete, true)
        assert.deepEqual(
            packets.filter((packet) => packet.id === 9105).map((packet) => protocol.decode(protocol.byId.get(9105).rsp, packet.payload).u32s),
            [[10050]],
        )
        const revision = s.worldPointRewardRevision
        const again = activate(f, source)
        assert.equal(again.filter((packet) => packet.id === 9105).length, 0)
        assert.equal(f.state().worldPointRewardRevision, revision)
        assert.deepEqual(f.state().world.points, [10050])
        // Re-login and enter the map: the client must receive the persisted point.
        const session2 = {}
        f.call('EnterGame', { open_id: 'f024-statue-activate' }, session2)
        const enter = f.call('EnterWorldMap', { map_id: 100 }, session2)
        const syncs = enter
            .filter((packet) => packet.id === 9105)
            .map((packet) => protocol.decode(protocol.byId.get(9105).rsp, packet.payload).u32s)
        assert.ok(syncs.some((ids) => ids.includes(10050)), JSON.stringify(syncs))
    } finally {
        f.store.close()
    }
})

test('[反向] 登记条件未达成时拒绝激活且不写任何状态', () => {
    const f = fixture('premature')
    try {
        const source = prepareWorld(f, { taskDone: false })
        const before = structuredClone(f.state())
        assert.throws(
            () => activate(f, source),
            (error) => error.code === 10358,
        )
        assert.deepEqual(f.state(), before)
        assert.equal(f.state().worldObjects['100:200128'], undefined)
        assert.deepEqual(f.state().world.points, [])
    } finally {
        f.store.close()
    }
})

test('[治疗] 神像治疗恢复队伍 HP/死亡，保留 SP，不动后台角色', () => {
    const f = fixture('heal')
    try {
        const source = prepareWorld(f)
        activate(f, source)
        let hero, dead, bench, pet, petMax
        f.edit((draft) => {
            const slots = group(draft).heros
            for (const slot of slots) slot.hero_id = '0'
            hero = draft.player.heros_info.heros[0]
            dead = draft.player.heros_info.heros[1]
            bench = draft.player.heros_info.heros[2]
            slots[0].hero_id = hero.guid
            slots[1].hero_id = dead.guid
            group(draft).control = hero.guid
            const infos = draft.player.heros_info.battle_infos
            const info = (h) => {
                let row = infos.find((x) => x.hero_id === h.guid)
                if (!row) infos.push((row = { hero_id: h.guid, hp: 0, sp: 0, alive_state: 0 }))
                return row
            }
            Object.assign(info(hero), { hp: 1, sp: 7, alive_state: 0, rescue_val: 500, final_blow_guid: '123' })
            Object.assign(info(dead), { hp: 0, sp: 5, alive_state: 1 })
            Object.assign(info(bench), { hp: 2, sp: 9, alive_state: 0 })
            pet = draft.pets.find((item) => tables.find('template_value', item.config_id))
            for (const item of draft.pets) item.hero_id = '0'
            pet.hero_id = hero.guid
            petMax = heroBattleLimits(
                petModules(tables, draft, pet, [heroModules(tables, draft, hero)]),
            ).hp
            draft.combat = {
                map_id: 100,
                skills: {},
                bullets: {},
                elements: {},
                entities: { [pet.guid]: { uuid: pet.guid, hp: 0, alive_state: 1 } },
                petSp: { [pet.guid]: 9 },
                friendlyPets: {
                    [pet.guid]: {
                        version: 1,
                        uuid: pet.guid,
                        hp: 0,
                        max_hp: petMax,
                        alive_state: 1,
                        duration: 60,
                        remaining: 30,
                        clock: { at: now, session: '0'.repeat(64), running: true, ready: false },
                    },
                },
            }
        })
        const heroMax = heroBattleLimits(heroModules(tables, f.state(), hero)).hp
        const packets = f.call('WorldMapActiveBehavior', { type: 3 })
        const s = f.state()
        const info = (id) => s.player.heros_info.battle_infos.find((row) => row.hero_id === id)
        assert.equal(info(hero.guid).hp, heroMax)
        assert.equal(info(hero.guid).alive_state, 0)
        assert.equal(info(hero.guid).sp, 7)
        assert.equal(info(dead.guid).hp, heroBattleLimits(heroModules(tables, s, dead)).hp)
        assert.equal(info(dead.guid).alive_state, 0)
        assert.equal(info(dead.guid).sp, 5)
        assert.deepEqual(info(bench.guid), { hero_id: bench.guid, hp: 2, sp: 9, alive_state: 0 })
        assert.equal(s.combat.petSp[pet.guid], 9)
        const infos = decodeInfos(f, packets)
        assert.ok(infos.some((row) => row.uuid === hero.guid && row.hp === heroMax && row.reason === 1))
        assert.ok(infos.every((row) => row.sp === undefined), 'recovery must not refill SP')
    } finally {
        f.store.close()
    }
})

test('[治疗] 神像治疗同步恢复友好奇波生命账本与救援/终结标记', () => {
    const f = fixture('pet-ledger')
    try {
        const source = prepareWorld(f)
        activate(f, source)
        let hero, pet, petMax
        f.edit((draft) => {
            const slots = group(draft).heros
            for (const slot of slots) slot.hero_id = '0'
            hero = draft.player.heros_info.heros[0]
            slots[0].hero_id = hero.guid
            group(draft).control = hero.guid
            const row = draft.player.heros_info.battle_infos.find((x) => x.hero_id === hero.guid)
            Object.assign(row, { hp: 1, alive_state: 0, rescue_val: 500, final_blow_guid: '123' })
            pet = draft.pets.find((item) => tables.find('template_value', item.config_id))
            for (const item of draft.pets) item.hero_id = '0'
            pet.hero_id = hero.guid
            petMax = heroBattleLimits(petModules(tables, draft, pet, [heroModules(tables, draft, hero)])).hp
            draft.combat = {
                map_id: 100,
                skills: {},
                bullets: {},
                elements: {},
                entities: { [pet.guid]: { uuid: pet.guid, hp: 0, alive_state: 1 } },
                petSp: { [pet.guid]: 9 },
                friendlyPets: {
                    [pet.guid]: {
                        version: 1,
                        uuid: pet.guid,
                        hp: 0,
                        max_hp: petMax,
                        alive_state: 1,
                        duration: 60,
                        remaining: 30,
                        clock: { at: now, session: '0'.repeat(64), running: true, ready: false },
                    },
                },
            }
        })
        f.call('WorldMapActiveBehavior', { type: 3 })
        const s = f.state()
        const heroRow = s.player.heros_info.battle_infos.find((x) => x.hero_id === hero.guid)
        assert.equal(heroRow.rescue_val ?? 0, 0)
        assert.equal(heroRow.final_blow_guid, undefined)
        const life = s.combat.friendlyPets[pet.guid]
        assert.equal(life.alive_state, 0)
        assert.equal(life.hp, petMax)
        assert.equal(life.max_hp, petMax)
        assert.equal(life.remaining, 0)
        assert.equal(life.clock, undefined)
    } finally {
        f.store.close()
    }
})

test('[反向] 满血再次治疗不改变队伍与奇波状态', () => {
    const f = fixture('full')
    try {
        const source = prepareWorld(f)
        activate(f, source)
        f.call('WorldMapActiveBehavior', { type: 3 })
        const before = structuredClone({
            battle: f.state().player.heros_info.battle_infos,
            combat: f.state().combat,
        })
        f.call('WorldMapActiveBehavior', { type: 3 })
        assert.deepEqual(
            { battle: f.state().player.heros_info.battle_infos, combat: f.state().combat },
            before,
        )
    } finally {
        f.store.close()
    }
})
