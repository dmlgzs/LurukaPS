import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'

test('accepted player battle entry records carried pet species once, atomically and across duplicate-instance/relogin', () => {
    const f = petModelFixture('pet-combat-species-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        assert(achievementCatalogue(f.tables).rules.get(4020043).supported, 'FightWithPet source is supported')
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = activeFormationManager(state()),
            hero = manager.groups.find((g) => g.id === manager.cur_group).control,
            pet = f.owned(500001),
            fixed = currentFixedGroup(f.tables, state(), { minHp: 2 }),
            enemy = fixed.ids[0]
        f.call('WearPet', { hero_guid: hero, pet_guid: pet.guid })
        assert.equal(
            state().petCombatSpeciesProgress,
            undefined,
            'ownership, GM acquisition and equipping are not participation',
        )
        const history = f.tables
            .get('pet')
            .filter((r) => r.id !== pet.config_id && petModelEligibility(f.tables, r.id).eligible)
            .slice(0, 99)
            .map((r) => r.id)
        assert.equal(new Set(history).size, 99)
        f.store.transact(f.session.id, 0, (s) => {
            s.petCombatSpeciesProgress = { version: 1, revision: 0, species: history }
        })
        const enter = () =>
            f.call('ObjHatredIncSync', { inc: true, info: { id: enemy, player_obj_ids: [f.session.id] } })
        const before = structuredClone(state()),
            disk = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let failed = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === notice && data.achievements.some((a) => a.id === 4020043 && a.count[0] === 100)) {
                failed = true
                throw Error('pet-species-entry-codec')
            }
            return encode.call(this, type, data, ...args)
        }
        assert.throws(enter, /pet-species-entry-codec/)
        f.protocol.encode = encode
        assert(failed)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        const packets = enter(),
            root = state().petCombatSpeciesProgress
        assert.equal(root.species.length, 100)
        assert(root.species.includes(pet.config_id))
        assert.equal(JSON.parse(sql().state).petCombatSpeciesProgress.species.length, 100)
        const sync = packets
            .filter((p) => p.id === 9900)
            .flatMap((p) => f.protocol.decode(notice, p.payload).achievements)
            .find((a) => a.id === 4020043)
        assert.deepEqual(sync.count, [100])
        assert(BigInt(sync.finish_time) > 0n)
        enter()
        f.call('PlayerHatredIncSync', { inc: true, info: { id: String(f.session.id), target_obj_ids: [enemy] } })
        assert.equal(
            state().petCombatSpeciesProgress.revision,
            1,
            'the opposite edge and repeated entry are not new species',
        )
        f.call('HatredResetSync', { is_player: false, obj_id: enemy })
        f.call('GMCommand', modelCommand('give', [5, pet.config_id, 1]))
        const duplicate = state().pets.find((p) => p.config_id === pet.config_id && p.guid !== pet.guid)
        assert(duplicate)
        f.call('WearPet', { hero_guid: hero, pet_guid: duplicate.guid })
        enter()
        assert.equal(state().petCombatSpeciesProgress.species.length, 100)
        assert.equal(
            state().petCombatSpeciesProgress.revision,
            1,
            'another instance of one species does not count twice',
        )
        f.call('AchievementReward', { u32: 4020043 })
        assert(state().achievements.entries[4020043].claimed)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(state().petCombatSpeciesProgress.species.length, 100)
        assert(state().achievements.entries[4020043].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
