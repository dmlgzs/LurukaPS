import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { ErrorCode } from '../src/error-codes.js'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { arenaGeometry, insideArenaRegion } from '../src/npc-kibo-geometry.js'

test('the gym duel deploys both sides inside its own arena and can be surrendered', () => {
    const f = npcArenaFixture('arena-gym-geometry', 3010, { layoutVersion: 5 })
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.taskRecords = f.tables.get('task').map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            state.player.basic_info.lv = 70
        })
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('MultiCampaignPlayerLoaded')
        f.call('MultiCampaignPlayerLoadFinish')
        const own = Object.values(f.state().combat.npcDuel.actors).find((actor) => actor.camp === 1)
        f.call('KiboDuelArenaSetFirstReq', { pet_guid: own.source_guid })
        f.call('KiboDuelArenaFirstConfirmReq')
        f.advance(Math.ceil(f.state().combat.npcDuel.intro_until * 1000) - f.nowMs)
        f.tick()
        const area = arenaGeometry(f.tables, f.duel.id),
            run = f.state().combat.npcDuel,
            fighting = Object.values(run.actors).filter((actor) => run.in_fight[actor.uuid])
        assert.deepEqual([...new Set(fighting.map((actor) => actor.camp))].sort(), [1, 2])
        // Both trainers summon on their own half.
        assert(insideArenaRegion(area, 1, area.points.blue_summon))
        assert(insideArenaRegion(area, 2, area.points.red_summon))
        assert(!insideArenaRegion(area, 1, area.points.red_summon))
        for (let second = 0; second < 5; second++) {
            f.advance(1000)
            f.tick()
        }
        f.call('KiboDuelSurrender')
        assert(f.state().combat?.npcDuel?.result ?? !f.state().multiCampaign)
    } finally {
        f.close()
    }
})

test('an arena without an exported prefab takes the same geometry from the position table', () => {
    const tables = new Tables(configuration().tables),
        maps = tables.get('kibo_duel_map').filter((map) => [20003, 20005, 20006, 20007, 20008].includes(map.prefabID)),
        copy = (id) => id + 9000000,
        duels = maps.map((map) => ({ id: copy(map.id), mapId: copy(map.id) })),
        paths = tables.get('world_pos_path')
    const copies = new Tables(configuration().tables)
    copies.cache.set('kibo_duel', [...maps.map((map) => ({ id: map.id, mapId: map.id })), ...duels])
    copies.cache.set('kibo_duel_map', [
        ...maps,
        ...maps.map((map) => ({ ...map, id: copy(map.id), prefabID: copy(map.prefabID) })),
    ])
    copies.cache.set('world_pos_path', [
        ...paths,
        ...paths.map((row) => ({ ...row, id: -row.id, sceneId: copy(row.sceneId) })),
    ])
    for (const map of maps) {
        const exact = arenaGeometry(copies, map.id),
            derived = arenaGeometry(copies, copy(map.id))
        assert.notEqual(derived, exact)
        for (const key of ['shape', 'radius', 'side_radius']) assert.equal(derived[key], exact[key])
        for (const key of ['center', 'forward'])
            for (const axis of ['x', 'y', 'z'])
                assert(Math.abs(derived[key][axis] - exact[key][axis]) < 0.002, `${map.prefabID} ${key}.${axis}`)
    }
    copies.cache.set('world_pos_path', [])
    const fresh = new Tables(configuration().tables)
    for (const name of ['kibo_duel', 'kibo_duel_map', 'world_pos_path']) fresh.cache.set(name, copies.get(name))
    assert.throws(
        () => arenaGeometry(fresh, duels[0].id),
        (error) => error.code === ErrorCode.GameConfig,
    )
})

test('every NPC duel of the loaded tables has an arena', () => {
    const tables = new Tables(configuration().tables)
    for (const duel of tables.get('kibo_duel'))
        if (duel.type === 1 && tables.find('kibo_duel_map', duel.mapId))
            assert(arenaGeometry(tables, duel.id).radius > 0)
})
