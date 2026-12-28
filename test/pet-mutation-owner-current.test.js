import test from 'node:test'
import assert from 'node:assert/strict'
import { mainEntrustFixture } from './main-entrust-clear-fixture.js'
import { createPets } from '../src/pets.js'
import { permanentPetGuid, parsePetGuid } from '../src/pet-guid.js'
import { captureMutationClaimPets, createMutationSourceRuntime } from '../src/pet-mutation-source.js'
import { readMutationCreditState, mutationOwnedPet, MutationSourceSkipTag } from '../src/pet-mutation-state.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'
import { ReplayWindow } from '../src/replay.js'

test('current mutation source quarantines a foreign GUID without rewriting it and credits canonical pets through one atomic paid claim', () => {
    const f = mainEntrustFixture('mutation-current-owner')
    const state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.id())
    let ids
    try {
        assert.equal(f.game.handlers.has(f.protocol.byName.get('CSProtoUseMutationTimes').id), false)
        f.edit((s) => {
            ids = createPets(f.tables, s, 500001, 2, 1001, () => 0).map((p) => p.guid)
            grantRewards(f.tables, s, [{ itemtype: 1, itemid: 107002, itemnum: 1 }])
        })
        const manager = state().player.group_mgrs.find((r) => r.type === 1),
            party = manager.groups.find((r) => r.id === manager.cur_group),
            heroes = state()
                .player.heros_info.heros.filter((r) => !r.trail && r.type !== 2)
                .slice(0, 2)
        assert(heroes.length >= 2)
        f.call('QuickChangeGroupInfo', {
            type: 1,
            id: party.id,
            infos: heroes.map((r, i) => ({ hero_guid: r.guid, pet_guid: ids[i] ?? '0' })),
        })
        const current = state(),
            foreign = structuredClone(current),
            old = ids[1],
            foreignGuid = permanentPetGuid(foreign.player.basic_info.id + 1, parsePetGuid(old).index)
        foreign.pets.find((p) => p.guid === old).guid = foreignGuid
        for (const hero of foreign.player.heros_info.heros) if (hero.pet_id === old) hero.pet_id = foreignGuid
        for (const group of foreign.player.group_mgrs.find((m) => m.type === 1).groups)
            for (const slot of group.heros) if (slot.pet_id === old) slot.pet_id = foreignGuid
        const untouched = structuredClone(foreign),
            capture = captureMutationClaimPets(foreign, f.now()),
            rejected = capture.beneficiaries.find((r) => r.pet_guid === foreignGuid)
        assert.equal(rejected.status, 'quarantined')
        assert.equal(rejected.tag, MutationSourceSkipTag.QualificationUnverifiable)
        assert.equal(readMutationCreditState(f.tables, foreign, foreignGuid).status, 'quarantined')
        assert.throws(
            () => mutationOwnedPet(foreign, foreignGuid),
            (e) => e.code === ErrorCode.PetNotExist,
        )
        assert.deepEqual(foreign, untouched)
        assert.equal(capture.beneficiaries.find((r) => r.pet_guid === ids[0]).status, 'eligible')
        for (const guid of ids) assert.equal(mutationOwnedPet(current, guid).guid, guid)

        f.game.mutationSourceRuntime = createMutationSourceRuntime()
        f.game.rng = () => 0
        f.win(1)
        assert.equal(Object.keys(state().petMutation?.claimResults ?? {}).length, 0)
        const box = f.chest(),
            request = { box_id: box.id, times: 2 },
            paid = parseRewards(box.need)
                .filter((r) => r.itemtype === 10 && r.itemid === 3)
                .reduce((n, r) => n + r.itemnum * request.times, 0),
            step = 40
        assert(paid >= step && paid < step * 100)
        const before = state(),
            stored = disk(),
            petSyncType = f.protocol.byName.get('CSProtoPetInfoSync').rsp,
            encode = f.protocol.encode.bind(f.protocol)
        f.protocol.encode = (name, value) => {
            if (name === petSyncType) throw Error('mutation owner sync codec failure')
            return encode(name, value)
        }
        assert.throws(() => f.call('StaminaBoxGet', request), /mutation owner sync codec failure/)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), stored)
        const claimSequence = () =>
            f.store.db.prepare('SELECT value FROM sequences WHERE name=?').get('mutation-source-paid-claim:' + f.id())
                ?.value ?? 0
        assert.equal(claimSequence(), 0)
        f.protocol.encode = encode
        let acceptedFrame
        const dispatch = f.game.dispatch.bind(f.game)
        f.game.dispatch = (session, frame) => {
            acceptedFrame = [session, frame]
            return dispatch(session, frame)
        }
        const packets = f.call('StaminaBoxGet', request),
            after = state(),
            receipts = Object.values(after.petMutation.claimResults),
            wire = packets
                .filter((p) => p.id === 6517)
                .flatMap((p) => f.protocol.decode(petSyncType, p.payload).pet_infos.pets)
        assert.equal(receipts.length, 1)
        assert.equal(receipts[0].primary.local_claim_id, '1')
        assert.equal(claimSequence(), 1)
        assert.equal(receipts[0].primary.paid_stamina, paid)
        assert.equal(after.entrust.run.chest_claimed, true)
        for (const guid of ids) {
            const count = Math.floor(paid / step)
            assert.equal(after.pets.find((p) => p.guid === guid).mutation_times, count)
            assert.equal(after.petMutation.pets[guid].remainder, paid % step)
            assert.equal(wire.find((p) => p.guid === guid).mutation_times, count)
        }
        const ack = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoStaminaBoxGet').id)
        assert(ack > packets.findIndex((p) => p.id === 6517))
        assert.deepEqual(JSON.parse(disk().state).petMutation, after.petMutation)
        // server.js checks ReplayWindow before dispatching a same-sequence
        // retry. Cache these actual output payloads without opening a socket.
        const replay = new ReplayWindow(),
            payloads = packets.map((p) => p.payload)
        replay.save(acceptedFrame[1], payloads)
        assert.deepEqual(replay.find(acceptedFrame[1]), payloads)
        assert.deepEqual(state(), after)
        f.login()
        assert.deepEqual(state().petMutation, after.petMutation)
        assert.deepEqual(
            ids.map((id) => state().pets.find((p) => p.guid === id).mutation_times),
            ids.map((id) => after.pets.find((p) => p.guid === id).mutation_times),
        )
        const reloaded = state()
        f.call('StaminaBoxGet', request)
        assert.deepEqual(state().petMutation, reloaded.petMutation)
        assert.deepEqual(state().player.sbag_infos, reloaded.player.sbag_infos)
        assert.deepEqual(state().player.attr_infos, reloaded.player.attr_infos)
        assert.equal(claimSequence(), 1)
    } finally {
        f.close()
    }
})
