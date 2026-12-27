import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { heroBattleLimits, petModules, heroModules } from '../src/battle.js'
import { combatState } from '../src/combat-state.js'
import { preparePetHandbook } from '../src/pet-handbook.js'

test('11100 raising handbook MAXHP rebases the active pet without healing it or losing skill costs', (t) => {
    const f = petModelFixture('handbook-hp-cast')
    t.after(() => f.store.close())
    const { guid } = f.owned(500001)
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.call('MapLoadFinish')
    const owner = f.state().player.heros_info.heros[0].guid
    f.call('WearPet', { hero_guid: owner, pet_guid: guid })
    const prior = f.store.transact(f.session.id, 0, (s) => {
        const p = s.pets.find((p) => p.guid === guid)
        const hero = s.player.heros_info.heros.find((h) => h.guid === owner)
        p.lv = 100
        for (const line of p.comprehension) line.level = 7
        s.petHandbookCasts = { 500001: 49 }
        preparePetHandbook(f.tables, s, { force: true })
        const combat = combatState(s, f.game.clock())
        const max = heroBattleLimits(petModules(f.tables, s, p, [heroModules(f.tables, s, hero)])).hp
        combat.friendlyPets = {
            [guid]: {
                uuid: guid,
                hero_id: owner,
                config_id: p.config_id,
                version: 1,
                hp: max - 200,
                max_hp: max,
                alive_state: 0,
                duration: 20,
                remaining: 0,
            },
        }
        combat.petSp = { [guid]: 17 }
        return {
            skill_id: p.inherent_skills.find((a) => a.skill_slot === 206).skill_id,
            level: s.petHandbook[500001].lv,
            max,
        }
    })
    assert.equal(prior.level, 9)
    const cast = () =>
        f.call('SkillStart', { unit_id: guid, skill: { skill_id: prior.skill_id }, op_time: '1800000000000' })
    const before = structuredClone(f.state())
    const packet = f.game.packet
    try {
        f.game.packet = function (name, data, ...rest) {
            if (
                name === 'CSProtoObjBattleInfoSync' &&
                data.infos?.some((row) => row.uuid === guid && row.hp !== undefined)
            )
                throw Error('handbook-life-sync')
            return packet.call(this, name, data, ...rest)
        }
        assert.throws(cast, /handbook-life-sync/)
    } finally {
        f.game.packet = packet
    }
    assert.deepEqual(f.state(), before)
    const frames = cast()
    const after = f.state()
    assert.equal(after.petHandbook[500001].lv, 10)
    assert.equal(after.combat.friendlyPets[guid].max_hp, prior.max + 80)
    assert.equal(after.combat.friendlyPets[guid].hp, prior.max - 200)
    assert.equal(after.combat.petSp[guid], 0)
    const decode = (id) =>
        frames.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const actor = decode(10006)
        .flatMap((row) => row.heros)
        .find((a) => a.hero_guid === guid)
    assert.equal(heroBattleLimits(actor).hp, prior.max + 80)
    const life = decode(10009)
        .flatMap((row) => row.infos)
        .filter((r) => r.uuid === guid && r.hp !== undefined)
    assert.equal(life.length, 1)
    assert.equal(life[0].hp, prior.max - 200)
    assert.equal(life[0].sp, 0)
})
