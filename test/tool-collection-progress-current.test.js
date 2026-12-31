import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'
import { toolCollectionSource, toolCollectionYield } from '../src/tool-collection-progress.js'
import { savedRow } from './helpers/committed-player.js'

test('tool yield groups each material and rolls only its fractional part', () => {
    const f = petModelFixture('tool-yield-fraction')
    try {
        const drops = [
            { itemtype: 3, itemid: 1, itemnum: 2 },
            { itemtype: 3, itemid: 1, itemnum: 3 },
            { itemtype: 3, itemid: 2, itemnum: 2 },
            { itemtype: 10, itemid: 1, itemnum: 1 },
        ]
        const draw = (roll) => {
            let calls = 0
            const result = toolCollectionYield(f.tables, 3, drops, (max) => {
                calls++
                assert.equal(max, 10000)
                return roll
            })
            assert.equal(calls, 1)
            return result.map((r) => r.itemnum)
        }
        assert.deepEqual(draw(3999), [6, 3, 1])
        assert.deepEqual(draw(4000), [6, 2, 1])
        assert.deepEqual(
            drops.map((r) => r.itemnum),
            [2, 3, 2, 1],
        )
    } finally {
        f.store.close()
    }
})
test('current tools credit actual logging and mining reward units once without treating normal collection or unknown statistics as harvest history', () => {
    const f = petModelFixture('tool-collection-progress-current'),
        targets = [2040008, 2040009, 2040010, 2040011, 2040012, 2040013],
        map = 100,
        rows = f.tables.get('worldmap_100'),
        wood = rows.filter((r) => r.spawnerId === 11000 && !r.appearCond && !r.statusReward && !r.isstory),
        ore = rows.filter((r) => r.spawnerId === 10650 && !r.appearCond && !r.statusReward && !r.isstory),
        encode = f.protocol.encode,
        disk = () => savedRow(f.store, f.session.id)
    let hero,
        peer = f.session
    const call = (name, data = {}) => f.call(name, data, peer),
        approach = (row) => {
            const [x, y, z] = row.position.split('|').map((n) => Math.round(Number(n) * 100))
            call('StateUpdate', {
                move_msg: { map_id: map, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
            })
        },
        request = (row, type = 1, cfg = 1, mode = 1) => ({
            objs: [{ obj: { obj_id: row.id, complete: true }, interact_type: mode, tool_type: type, tool_cfg_id: cfg }],
        }),
        units = (packets) => {
            const id = f.protocol.byName.get('CSProtoWorldObjInteract').id,
                reply = f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((r) => r.id === id).payload)
            return reply.objs[0].rewards.rewards.filter((r) => r.itemtype === 3).reduce((n, r) => n + r.itemnum, 0)
        }
    try {
        assert(targets.every((id) => achievementCatalogue(f.tables).rules.get(id).supported))
        assert(wood.length >= 2 && ore.length >= 2)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            // Trusted99 earlier qualified material units, not an inventory or
            // completed-object backfill. This flow performs the final tool harvest.
            s.toolCollectionProgress = { version: 1, units: { 1: '99' } }
        })
        call('EnterWorldMap', { map_id: map, point_id: 10045 })
        call('MapLoadFinish')
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1)
        hero = manager.groups.find((r) => r.id === manager.cur_group).control
        // Component checks of the current5027 unlock formula; no technology
        // purchase/training or extra harvest is represented by these clones.
        const upgraded = structuredClone(f.state()),
            tech = f.tables.get('home_technology').find((r) => r.buffId === '5027'),
            woodSpawner = f.tables.find('world_spawner', wood[0].spawnerId)
        assert(tech && tech.buffParams === '1')
        upgraded.home.technology.levels[tech.type] = { level: tech.level, lastTime: 0, isOpened: true }
        assert.deepEqual(
            toolCollectionSource(f.tables, upgraded, wood[0], woodSpawner, request(wood[0], 1, 3).objs[0]),
            { action: 1 },
        )
        assert.equal(toolCollectionSource(f.tables, upgraded, wood[0], woodSpawner, request(wood[0]).objs[0]), null)
        upgraded.player.basic_info.lock_system.push(1506)
        assert.equal(
            toolCollectionSource(f.tables, upgraded, wood[0], woodSpawner, request(wood[0], 1, 3).objs[0]),
            null,
        )
        approach(wood[0])
        const before = f.state(),
            sql = disk(),
            syncType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === syncType) throw Error('tool-collection-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('WorldObjInteract', request(wood[0])), /tool-collection-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        const amount = units(call('WorldObjInteract', request(wood[0])))
        assert(amount > 0)
        assert.equal(f.state().toolCollectionProgress.units[1], String(99 + amount))
        assert(f.state().achievements.entries[targets[0]].finishTime > 0)
        const first = structuredClone(f.state().toolCollectionProgress)
        call('WorldObjInteract', request(wood[0]))
        assert.deepEqual(f.state().toolCollectionProgress, first)
        approach(ore[0])
        const mined = units(call('WorldObjInteract', request(ore[0], 2, 2)))
        assert(mined > 0)
        assert.equal(f.state().toolCollectionProgress.units[2], String(mined))
        assert.equal(f.state().toolCollectionProgress.units[1], first.units[1])
        approach(wood[1])
        assert(units(call('WorldObjInteract', request(wood[1], 0, 0, 0))) > 0)
        assert.equal(f.state().toolCollectionProgress.units[1], first.units[1], 'ordinary collection is not tool use')
        call('AchievementReward', { u32: targets[0] })
        const claimed = structuredClone(f.state().achievements.entries[targets[0]])
        call('AchievementReward', { u32: targets[0] })
        assert.deepEqual(f.state().achievements.entries[targets[0]], claimed)
        const unproven = structuredClone(f.state())
        delete unproven.toolCollectionProgress
        unproven.achievements.entries[targets[0]] = { value: 100, finishTime: 0, claimed: false }
        assert.deepEqual(
            achievementSnapshot(f.tables, unproven, 1800000000).achievements.find((r) => r.id === targets[0]).count,
            [0],
        )
        peer = {}
        call('EnterGame', { open_id: f.name })
        assert.deepEqual(f.state().achievements.entries[targets[0]], claimed)
        assert.deepEqual(JSON.parse(disk().state).toolCollectionProgress, f.state().toolCollectionProgress)
        // The fixture always rolls zero. The same spawner now gets mirror-iron yield.
        f.store.transact(f.session.id, 0, (s) => {
            for (const tech of f.tables.get('home_technology').filter((x) => x.buffId === '5027'))
                s.home.technology.levels[tech.type] = { level: tech.level, lastTime: 0, isOpened: true }
        })
        approach(wood[2])
        const stock = () => f.state().player.sbag_infos.items.reduce((sum, r) => sum + r.itemnum, 0)
        const oldStock = stock()
        const bonus = units(call('WorldObjInteract', request(wood[2], 1, 5)))
        assert.equal(stock() - oldStock, bonus)
        assert(bonus > amount)
        assert.equal(f.state().toolCollectionProgress.units[1], String(Number(first.units[1]) + bonus))
        const credited = f.state().toolCollectionProgress
        call('WorldObjInteract', request(wood[2], 1, 5))
        assert.deepEqual(f.state().toolCollectionProgress, credited)
        assert.equal(stock() - oldStock, bonus)
        f.store.transact(f.session.id, 0, (s) => {
            s.toolCollectionProgress.version = 999
        })
        const future = structuredClone(f.state().toolCollectionProgress)
        approach(ore[1])
        assert(units(call('WorldObjInteract', request(ore[1], 2, 6))) > 0)
        assert.deepEqual(f.state().toolCollectionProgress, future)
        assert.deepEqual(f.state().achievements.entries[targets[0]], claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
