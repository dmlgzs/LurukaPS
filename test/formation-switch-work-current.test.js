import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { ErrorCode } from '../src/error-codes.js'
import { grantRewards } from '../src/rewards.js'
import { refreshBattleState } from '../src/battle.js'

test('5981 permits a reserve with no living hero, but 5982 and active edits require a living control', () => {
    const f = petModelFixture('normal-formation-health')
    try {
        f.call('GMCommand', { command: Buffer.from('give 1 107002 1').toString('base64') })
        const [alive, down] = f.state().player.heros_info.heros
        f.store.transact(f.session.id, 0, (s) => {
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500126, itemnum: 3 }])
            refreshBattleState(f.tables, s)
            Object.assign(
                s.player.heros_info.battle_infos.find((row) => row.hero_id === down.guid),
                { hp: 0, alive_state: 1 },
            )
        })
        const [chosen] = f.state().pets
        const save = (id, heroes) =>
            f.call('QuickChangeGroupInfo', {
                type: 1,
                id,
                infos: heroes.map((h) => ({ hero_guid: h.guid, pet_guid: h === down ? chosen.guid : '0' })),
            })
        const activate = (group_id) => f.call('SwitchWorldGroup', { type: 1, group_id })
        const manager = () => f.state().player.group_mgrs.find((m) => m.type === 1)
        save(2, [down])
        const before = structuredClone(f.state())
        assert.throws(() => activate(2), { code: ErrorCode.GroupAllDead })
        assert.throws(() => save(1, [down]), { code: ErrorCode.CurGroupAllDead })
        assert.throws(() => activate(3), { code: ErrorCode.SetGroupNotSendHero })
        assert.deepEqual(f.state(), before)
        save(2, [down, alive])
        // The preceding quick save has already populated the attribute cache.
        // Inspect construction before unchanged deltas are filtered out.
        const attributes = [],
            publish = f.game.packet
        f.game.packet = function (name, data, ...args) {
            if (name === 'CSProtoHeroAttrInfoSync') attributes.push(...data.heros)
            return publish.call(this, name, data, ...args)
        }
        const packets = activate(2)
        f.game.packet = publish
        assert.equal(manager().cur_group, 2)
        assert.equal(manager().groups.find((row) => row.id === 2).control, alive.guid)
        assert.deepEqual(new Set(attributes.map((row) => row.hero_guid)), new Set([alive.guid, down.guid, chosen.guid]))
        assert.equal(f.state().player.heros_info.battle_infos.find((row) => row.hero_id === down.guid).hp, 0)
        const synced = packets.findIndex(
            (p) =>
                p.id === 5008 &&
                f.protocol.decode(f.protocol.byId.get(5008).rsp, p.payload).group_mgrs?.some((m) => m.cur_group === 2),
        )
        assert(synced >= 0 && synced < packets.findIndex((p) => p.id === 5982))
    } finally {
        f.store.close()
    }
})

test('5982 reconciles legacy home work before publishing the activated normal team', () => {
    const f = petModelFixture('solo-current-formation-switch-work')
    try {
        f.call('EnterHome')
        const species = f.tables
                .get('pet')
                .find(
                    (row) => f.tables.find('template_value', row.id) && petModelEligibility(f.tables, row.id).eligible,
                ),
            chosen = f.owned(species.id)
        f.call('PetStationInHomeHub', { pet_guid: chosen.guid, type: 0 })
        // Import just the conflicting bindings from an old save. The current
        // home-hub producer correctly clears them and cannot itself create this.
        f.store.transact(f.session.id, 0, (draft) => {
            const hero = draft.player.heros_info.heros[0],
                pet = draft.pets.find((row) => row.guid === chosen.guid),
                manager = draft.player.group_mgrs.find((row) => row.type === 1),
                target = manager.groups.find((row) => row.id === 2)
            hero.pet_id = pet.guid
            pet.hero_id = hero.guid
            target.heros = [{ hero_id: hero.guid, pet_id: pet.guid }]
            target.control = hero.guid
            manager.cur_group = 1
        })
        const before = f.state(),
            publish = f.game.packet
        assert(before.home.stationPets.includes(chosen.guid))
        assert.equal(before.pets.find((row) => row.guid === chosen.guid).work_status, 7)
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoHeroAttrInfoSync') throw Error('injected-switch-publication')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => f.call('SwitchWorldGroup', { type: 1, group_id: 2 }), /injected-switch-publication/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before, 'A failed publication must retain the previous team and work role')
        const packets = f.call('SwitchWorldGroup', { type: 1, group_id: 2 })
        let petReady = false,
            groupReady = false,
            acknowledged = false,
            homeReady = false
        for (const packet of packets) {
            const entry = f.protocol.byId.get(packet.id),
                data = f.protocol.decode(entry.rsp, packet.payload)
            if (entry.name === 'CSProtoPetInfoSync') {
                const pet = data.pet_infos?.pets.find((row) => row.guid === chosen.guid)
                assert(pet)
                assert.equal(pet.work_status ?? 0, 0)
                assert.equal(pet.work_build ?? 0, 0)
                assert.equal(pet.capacity_id ?? 0, 0)
                petReady = true
            }
            if (entry.name === 'CSProtoSyncPlayerData') {
                const manager = data.group_mgrs?.find((row) => row.type === 1 && row.cur_group === 2)
                if (manager) {
                    assert(petReady, 'The team receiver must see the reconciled pet role')
                    assert.equal(manager.src, 1, 'Home keeps its independent avatar')
                    groupReady = true
                }
            }
            if (entry.name === 'CSProtoHomeSync') homeReady = true
            if (entry.name === 'CSProtoSwitchWorldGroup') {
                assert(groupReady)
                acknowledged = true
            }
        }
        assert(acknowledged && homeReady)
        const after = f.state(),
            manager = after.player.group_mgrs.find((row) => row.type === 1)
        assert.equal(manager.cur_group, 2)
        assert.equal(manager.last_group, 1)
        assert(!after.home.stationPets.includes(chosen.guid))
        assert.deepEqual(after.home.builds, before.home.builds, 'Existing buildings and products are preserved')
        assert.equal(after.pets.length, before.pets.length)
        assert.equal(
            after.pets.find((row) => row.guid === chosen.guid).hero_id,
            manager.groups.find((row) => row.id === 2).control,
        )
    } finally {
        f.store.close()
    }
})
