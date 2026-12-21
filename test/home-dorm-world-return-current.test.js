import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { homeMapId } from '../src/home-dorm.js'

test('generic home entry from a dorm preserves the world return and skips legacy dorm history', () => {
    const f = petModelFixture('dorm-world-return-current')
    try {
        const origin = f.tables.position(f.tables.find('world_borthpos', 10045))
        let hero
        f.store.transact(f.session.id, 0, (state) => {
            grantRewards(f.tables, state, [{ itemtype: 1, itemid: 101010, itemnum: 1 }])
            hero = state.player.heros_info.heros.find((row) => row.conf_id === 101010).guid
            Object.assign(state.world, origin)
            state.home.builds.push({
                guid: 9001,
                build_id: 50011,
                build_type: 5,
                status: 1,
                locate: { block_id: 101, anchor: 7405623, direction: 0 },
            })
            state.home.inventory.push({ build_id: 50011, total_num: 1, used_num: 1, unlock: true })
        })
        f.call('EnterHome')
        f.call('HomeDormCheckIn', { build_guid: 9001, dorm_index: 1, hero_in: hero, hero_out: '0' })
        f.call('HomeDormEnter', { build_guid: 9001, hero_id: hero })
        const visit = f.state().home.dormVisit
        assert.equal(visit.return_position.map_id, homeMapId(f.tables))
        const dormMap = f.state().world.map_id
        assert.equal(f.tables.find('world_city', dormMap).type, 21)
        f.call('EnterHome')
        assert(!f.state().worldHistory.some((row) => row.map_id === dormMap))
        assert.equal(f.state().home.dormVisit, undefined)
        // An old persisted exclusive night-room entry must also be ignored.
        const config = f.tables.get('home_dorm_scene').find((row) => row.exclusivedormSceneNight)
        const night = Number(config.exclusivedormSceneNight.split('|')[0])
        const point = f.tables.get('world_borthpos').find((row) => row.cityId === night)
        assert(point)
        f.store.transact(f.session.id, 0, (state) => state.worldHistory.push(f.tables.position(point)))
        f.call('WorldQuitHome')
        assert.equal(f.state().world.map_id, origin.map_id)
        assert.deepEqual(f.state().world.pos, origin.pos)
        assert.equal(f.state().worldHistory.length, 0)
    } finally {
        f.store.close()
    }
})
