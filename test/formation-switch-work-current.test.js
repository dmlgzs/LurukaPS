import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { ErrorCode } from '../src/error-codes.js'
import { grantRewards } from '../src/rewards.js'
import { refreshBattleState } from '../src/battle.js'
import { prepareFormationPets } from '../src/formation-pet-transfer.js'

import { taskResourcePlan } from '../src/task-resource-consumption.js'

test('6512 clears only consumed instances from every saved reserve and still protects the active team', (t) => {
    const f = petModelFixture('reserve-release')
    t.after(() => f.store.close())
    const [saved, other] = f.store.transact(f.session.id, 0, (s) =>
        grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500023, itemnum: 2 }]).map((r) => r.guid),
    )
    for (const guid of [saved, other]) f.call('PetLock', { guid, lock_operate: false })
    const hero = f.state().player.heros_info.heros[0].guid
    const save = (id, pet_guid) =>
        f.call('QuickChangeGroupInfo', { type: 1, id, infos: [{ hero_guid: hero, pet_guid }] })
    const release = (...pet_list) => f.call('DelPet', { pet_list })
    save(1, other)
    save(2, saved)
    save(3, saved)
    save(4, other)
    const state = f.state()
    const normal = (s) => s.player.group_mgrs.find((m) => m.type === 1)
    const expected = structuredClone(normal(state))
    assert.equal(expected.cur_group, 1)
    assert.equal(state.pets.find((p) => p.guid === saved).hero_id, '0')
    assert.throws(
        () => release(saved, other),
        (e) => e.code === ErrorCode.PetInHero,
    )
    assert.throws(
        () =>
            taskResourcePlan({ tables: f.tables, state, now: 1800000000 }, [
                { item_type: 5, item_id: 500023, item_guid: other, item_count: 1 },
            ]),
        (e) => e.code === ErrorCode.PetInBattle,
    )
    assert.deepEqual(f.state(), state)
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (name, value, ...args) {
            if (name === this.byId.get(5008).rsp && value.group_mgrs?.some((m) => m.type === 1))
                throw Error('reserve-sync-codec')
            return encode.call(this, name, value, ...args)
        }
        assert.throws(() => release(saved), /reserve-sync-codec/)
        assert.deepEqual(f.state(), state)
    } finally {
        f.protocol.encode = encode
    }
    const frames = release(saved)
    const ack = frames.findIndex((p) => p.id === 6512)
    assert(ack > 0)
    const updates = frames
        .slice(0, ack)
        .filter((p) => p.id === 5008)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(5008).rsp, p.payload).group_mgrs ?? [])
        .filter((m) => m.type === 1)
    assert.equal(updates.length, 1)
    assert.equal(updates[0].cur_group, 1)
    assert.deepEqual(
        updates[0].groups.map((g) => [g.id, g.heros[0].hero_id, g.heros[0].pet_id]),
        [
            [2, hero, '0'],
            [3, hero, '0'],
        ],
    )
    for (const group of expected.groups.filter((g) => [2, 3].includes(g.id))) group.heros[0].pet_id = '0'
    assert.deepEqual(normal(f.state()), expected)
    assert.deepEqual(
        f.state().pets.map((p) => p.guid),
        [other],
    )
    f.call('SwitchWorldGroup', { type: 1, group_id: 2 })
    assert.equal(f.state().pets[0].hero_id, '0')
    save(4, '0')
    release(other)
    assert.equal(f.state().pets.length, 0)
})

test('idle three-pet team scans buildings once and preserves unrelated ranch lists', () => {
    let reads = 0
    const builds = new Proxy(
        Array.from({ length: 128 }, (_, i) => ({ guid: i + 1 })),
        {
            get(a, k) {
                if (typeof k === 'string' && /^\d+$/.test(k)) reads++
                return a[k]
            },
        },
    )
    const pets = [{ guid: '101' }, { guid: '102' }, { guid: '103' }]
    const slots = [{ pet_guid: '104' }]
    const state = { pets, home: { builds, stationPets: [], ranches: { 7: { product_pets: slots } } } }
    const transfer = () => prepareFormationPets({ state, now: 1800000000 }, pets)
    transfer()
    assert.equal(reads, builds.length)
    assert.equal(state.home.ranches[7].product_pets, slots)
    assert.equal(state.homeRevision, undefined)
    builds[10].auto_info = { water_pet: '102', water_target: 50 }
    builds[49].crop_info = { water_pet: '102' }
    transfer()
    assert.equal(builds[10].auto_info.water_pet, '0')
    assert.equal(builds[10].auto_info.water_target, 0)
    assert.equal(builds[49].crop_info.water_pet, '0')
    assert.equal(state.home.ranches[7].product_pets, slots)
    assert.equal(state.homeRevision, 1)
})

test('6552 publishes the live owner and active slot before success without deleting a reserve choice', (t) => {
    const f = petModelFixture('station-active-reserve')
    t.after(() => f.store.close())
    const pet = f.owned(500126)
    const hero = f.state().player.heros_info.heros[0].guid
    const infos = [{ hero_guid: hero, pet_guid: pet.guid }]
    f.call('QuickChangeGroupInfo', { type: 1, id: 1, infos })
    f.call('QuickChangeGroupInfo', { type: 1, id: 2, infos })
    f.call('EnterHome')
    const packets = f.call('PetStationInHomeHub', { pet_guid: pet.guid, type: 0 })
    const ack = packets.findIndex((p) => p.id === 6552)
    const before = packets.slice(0, ack)
    const delta = before
        .filter((p) => p.id === 5008)
        .map((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload))
        .find((p) => p.heros_info?.heros.some((h) => h.guid === hero && h.pet_id === '0'))
    assert(ack > 0 && delta)
    assert.equal(delta.heros_info.heros.length, 1)
    assert.equal(delta.group_mgrs.length, 1)
    const [manager] = delta.group_mgrs
    assert.equal(manager.src, 1)
    assert.deepEqual(
        manager.groups.map((g) => g.id),
        [1],
    )
    assert.equal(manager.groups[0].heros[0].pet_id, '0')
    const state = f.state()
    assert(state.home.stationPets.includes(pet.guid))
    assert.equal(state.player.group_mgrs.find((m) => m.type === 1).groups[1].heros[0].pet_id, pet.guid)
})

test('5981 saves independent reserve slots without withdrawing workers until 5982, including after login', (t) => {
    const f = petModelFixture('independent-reserve')
    t.after(() => f.store.close())
    f.call('GMCommand', { command: Buffer.from('give 5 500126 2').toString('base64') })
    const [a, b] = f.state().pets
    const hero = f.state().player.heros_info.heros[0].guid
    let session = f.session
    const save = (id, pet) =>
        f.call('QuickChangeGroupInfo', { type: 1, id, infos: [{ hero_guid: hero, pet_guid: pet }] }, session)
    const activate = (group_id) => f.call('SwitchWorldGroup', { type: 1, group_id }, session)
    const check = (current, worn) => {
        const s = f.state(),
            m = s.player.group_mgrs.find((r) => r.type === 1)
        assert.equal(m.cur_group, current)
        assert.deepEqual(
            m.groups.slice(0, 2).map((g) => g.heros[0].pet_id),
            [a.guid, b.guid],
        )
        assert.equal(s.player.heros_info.heros.find((h) => h.guid === hero).pet_id, worn)
        for (const p of [a, b])
            assert.equal(s.pets.find((x) => x.guid === p.guid).hero_id, p.guid === worn ? hero : '0')
    }
    const built = []
    const publish = f.game.packet
    f.game.packet = function (name, data, ...args) {
        if (name === 'CSProtoSyncPlayerData' && data.group_mgrs)
            built.push(data.group_mgrs.map((m) => [m.type, m.cur_group, m.groups.map((g) => g.id)]))
        return publish.call(this, name, data, ...args)
    }
    save(1, a.guid)
    assert.deepEqual(built.splice(0), [[[1, 1, [1]]]])
    f.call('EnterHome')
    f.call('PetStationInHomeHub', { pet_guid: b.guid, type: 0 })
    const saved = save(2, b.guid)
    check(1, a.guid)
    assert(f.state().home.stationPets.includes(b.guid))
    assert(!saved.some((p) => [6517, 6102, 10006, 10009].includes(p.id)))
    const index = saved.findIndex((p) => p.id === 5008)
    assert(index >= 0 && index < saved.findIndex((p) => p.id === 5981))
    const group = f.protocol.decode(f.protocol.byId.get(5008).rsp, saved[index].payload).group_mgrs[0]
    assert.equal(group.src, 1)
    assert.deepEqual(
        group.groups.map((g) => g.id),
        [2],
    )
    session = {}
    f.call('EnterGame', { open_id: f.name }, session)
    check(1, a.guid)
    built.length = 0
    const out = activate(2)
    assert.deepEqual(built, [[[1, 2, [2]]]])
    f.game.packet = publish
    assert(!f.state().home.stationPets.includes(b.guid))
    check(2, b.guid)
    const sync = out.findIndex(
        (p) =>
            p.id === 5008 &&
            f.protocol
                .decode(f.protocol.byId.get(p.id).rsp, p.payload)
                .heros_info?.heros.some((h) => h.guid === hero && h.pet_id === b.guid),
    )
    assert(sync >= 0 && sync < out.findIndex((p) => p.id === 5982))
    activate(1)
    check(1, a.guid)
    save(2, '0')
    activate(2)
    assert.equal(f.state().player.heros_info.heros.find((h) => h.guid === hero).pet_id, '0')
    activate(1)
    assert.equal(f.state().player.heros_info.heros.find((h) => h.guid === hero).pet_id, a.guid)
})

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
