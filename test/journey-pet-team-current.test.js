import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { journeyModel } from '../src/journey.js'

test('current5981 and6509 observe the active pet team, decrease partial counts and complete at the real level boundary', () => {
    const f = achievementFixture('journey-pet-team-current'),
        { tables } = f,
        encode = f.protocol.encode,
        target = () => f.state().journey.targets[1520401]
    let heroes, pets
    try {
        assert(journeyModel(tables).byTarget.get(1520401).supported)
        f.store.transact(f.session.id, 0, (state) => {
            // Qualified roster/levels only; no full storyline or level grind.
            state.tasks = []
            state.taskRecords = tables.get('task').map((row) => ({ task_id: row.id, count: 1 }))
            state.player.basic_info.lv = 50
            const rewards = grantRewards(
                tables,
                state,
                [
                    ...[101010, 101008, 101003].map((itemid) => ({ itemtype: 1, itemid, itemnum: 1 })),
                    { itemtype: 5, itemid: 500023, itemnum: 3 },
                    { itemtype: 3, itemid: 402000, itemnum: 26 },
                    { itemtype: 10, itemid: 2, itemnum: 1000000 },
                ],
                0,
                { randomInt: () => 0 },
            )
            heroes = rewards.filter((row) => row.itemtype === 1).map((row) => row.guid)
            pets = rewards.filter((row) => row.itemtype === 5).map((row) => row.guid)
            for (const [index, guid] of pets.entries()) {
                const pet = state.pets.find((row) => row.guid === guid)
                pet.lv = index < 2 ? 50 : 49
                pet.exp = 0
            }
        })
        const manager = f.state().player.group_mgrs.find((row) => row.type === 1),
            request = (ids) => ({
                type: 1,
                id: manager.cur_group,
                infos: heroes.map((hero_guid, i) => ({ hero_guid, pet_guid: ids[i] ?? '0' })),
            })
        f.call('QuickChangeGroupInfo', request([pets[0], pets[1]]))
        assert.equal(target().value, 2, 'an owned but unselected pet is not part of the team')
        f.call('QuickChangeGroupInfo', request([pets[0]]))
        assert.equal(target().value, 1, 'unfinished state progress follows the actual team')
        // A trusted automatic-restoration checkpoint, not a trial scene run.
        // No pet revision is changed: a non-formation request must notice the
        // selection signature independently of its protocol name.
        f.store.transact(f.session.id, 0, (state) => {
            const group = state.player.group_mgrs
                .find((row) => row.type === 1)
                .groups.find((row) => row.id === manager.cur_group)
            group.heros = heroes.map((hero_id, i) => ({ hero_id, pet_id: pets[i] }))
            for (const [i, guid] of heroes.entries())
                state.player.heros_info.heros.find((row) => row.guid === guid).pet_id = pets[i]
            for (const [i, guid] of pets.entries()) state.pets.find((row) => row.guid === guid).hero_id = heroes[i]
        })
        const petRevision = f.state().petRevision
        f.call('ChangeSign', { sign: Buffer.from('team checkpoint').toString('base64') })
        assert.equal(
            f.state().petRevision,
            petRevision,
            'selection notification does not depend on a pet revision change',
        )
        assert.equal(target().value, 2)
        const before = f.state(),
            responseType = f.protocol.byName.get('CSProtoLvUpPet').rsp,
            levelUp = { pet_id: pets[2], items: [{ item_id: 402000, item_num: 26 }] }
        f.protocol.encode = function (name, value) {
            if (name === responseType) throw Error('pet-team level rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('LvUpPet', levelUp), /pet-team level rollback/)
        f.protocol.encode = encode
        assert.deepEqual(f.state().pets, before.pets)
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        assert.equal(target().value, 2)
        const packets = f.call('LvUpPet', levelUp),
            syncId = f.protocol.byName.get('SCProtoJourneySync').id,
            synced = f.protocol
                .decode('SCJourneySync', packets.find((packet) => packet.id === syncId).payload)
                .journey_target.find((row) => row.target_id === 1520401)
        assert.equal(f.state().pets.find((row) => row.guid === pets[2]).lv, 50)
        assert.equal(target().value, 3)
        assert.equal(target().complete, true)
        assert.equal(synced.target_reward_status, 1)
        assert(packets.findIndex((packet) => packet.id === syncId) < packets.findIndex((packet) => packet.id === 6509))
        f.call('QuickChangeGroupInfo', request([]))
        assert.equal(target().complete, true)
        assert.equal(target().value, 3, 'completed one-time targets remain accepted')
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
