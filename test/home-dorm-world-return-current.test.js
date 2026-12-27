import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { homeMapId } from '../src/home-dorm.js'
import { combatState } from '../src/combat-state.js'
import { heroSkillSlotBindings } from '../src/battle.js'

function prepareDorm(f) {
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
    return { origin, hero }
}

test('6101 home, 6212 visit, 6209 style, 6213 leave and 9135 return preserve permanent party only', (t) => {
    const f = petModelFixture('dorm-permanent-party-current')
    t.after(() => f.store.close())
    const { origin, hero } = prepareDorm(f)
    const main = f.state().player.heros_info.heros.find((h) => h.type === 1)
    const pet = f.owned(500024)
    f.call('QuickChangeGroupInfo', { type: 1, id: 1, infos: [{ hero_guid: main.guid, pet_guid: pet.guid }] })
    const logic = new Map(f.tables.get('skillsub_logic').map((s) => [s.skillId, s]))
    const [id] = [...heroSkillSlotBindings(f.tables, f.state(), main).keys()].filter(
        (k) => logic.get(k)?.coolDownCount === 0 && logic.get(k).coolDown > 5000,
    )
    assert(id)
    const begin = 1800000000000,
        cd = logic.get(id).coolDown,
        deadline = String(begin + cd)
    f.store.transact(f.session.id, 0, (s) => {
        grantRewards(f.tables, s, [{ itemtype: 40, itemid: 10101001, itemnum: 1 }])
        const b = combatState(s, begin / 1000)
        b.petSp = { [pet.guid]: 37 }
        b.friendlyPets = {
            [pet.guid]: {
                version: 1,
                uuid: pet.guid,
                hp: 123,
                max_hp: 1000,
                alive_state: 0,
                remaining: 0,
                duration: 30,
            },
        }
        b.heroCooldowns = {
            version: 1,
            actors: { [main.guid]: { [id]: { skill_id: id, begin_time: String(begin), cd_time_p: deadline, cd } } },
        }
        b.entities['999'] = { sp: 1 }
    })
    function cut(name, req) {
        const frames = f.call(name, req)
        const { world, combat } = f.state()
        assert.equal(combat?.map_id, world.map_id, name)
        assert.deepEqual(combat.entities, {})
        assert.equal(combat.friendlyPets?.[pet.guid]?.hp, 123, name)
        assert.equal(combat.petSp[pet.guid], 37, name)
        const packets = (id) =>
            frames.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
        const life = packets(10009)
            .flatMap((p) => p.infos)
            .find((r) => r.uuid === pet.guid)
        assert.deepEqual([life?.hp, life?.sp], [123, 37], name)
        assert(
            packets(10800).some(
                (row) =>
                    row.guid === main.guid && row.skill_info.some((s) => s.skill_id === id && s.cd_time_p === deadline),
            ),
            name,
        )
        if (name === 'HomeDormEnter' || name === 'ChangeHeroBackGround') {
            const homes = frames.filter((p) => p.id === 6102)
            assert.equal(homes.length, 1, name)
            assert(frames.indexOf(homes[0]) < frames.findIndex((p) => p.id === 6215))
            const background = packets(6102)[0].dorm.hero_back_ground.find((r) => r.hero_id === hero)
            if (name === 'ChangeHeroBackGround') assert.equal(background?.itemid, 10101001)
            assert.equal(packets(6217)[0].hero_id, hero)
            assert(frames.findIndex((p) => p.id === 6217) < frames.findIndex((p) => p.id === 9103))
        }
        return world.map_id
    }
    const room = { build_guid: 9001, hero_id: hero }
    assert.equal(cut('EnterHome'), homeMapId(f.tables))
    f.call('HomeDormCheckIn', { build_guid: 9001, dorm_index: 1, hero_in: hero, hero_out: '0' })
    const normal = cut('HomeDormEnter', room)
    assert.notEqual(cut('ChangeHeroBackGround', { ...room, itemid: 10101001, is_change: true }), normal)
    assert.equal(cut('HomeDormQuit'), homeMapId(f.tables))
    assert.equal(cut('WorldQuitHome'), origin.map_id)
})

test('generic home entry from a dorm preserves the world return and skips legacy dorm history', () => {
    const f = petModelFixture('dorm-world-return-current')
    try {
        const { origin, hero } = prepareDorm(f)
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
