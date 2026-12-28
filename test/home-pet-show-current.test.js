import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { createPets } from '../src/pets.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { repairIdleHomePetModelBindings } from '../src/pet-model-home.js'
import { migratePetReferences, petReferenceAllocationFloor } from '../src/pet-guid-references.js'
import { permanentPetGuid } from '../src/pet-guid.js'
import { ErrorCode } from '../src/error-codes.js'

test('current6198 maintains both display bindings through transfer, stationing, storage, release and private restart', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-pet-show-')),
        config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        now = 1800000000,
        file = path.join(directory, 'case.sqlite')
    let store,
        game,
        session = {},
        seq = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => now })
        },
        state = () => store.load(session.id).state,
        call = (name, data = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
        },
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        show = (build_guid, pet_guid) => call('HomePetShowSet', { build_guid, pet_guid }),
        enter = () => call('EnterGame', { open_id: 'solo-current-pet-show' })
    try {
        build()
        enter()
        call('EnterHome')
        let a, b, p, q
        const species = tables
            .get('pet')
            .find(
                (row) =>
                    row.isRelease === 1 &&
                    tables.find('template_value', row.id) &&
                    petModelEligibility(tables, row.id).eligible,
            )
        assert(species)
        store.transact(session.id, 0, (draft) => {
            const home = draft.home,
                origin = home.builds[0].locate
            a = home.nextBuildGuid++
            b = home.nextBuildGuid++
            home.inventory.push({ build_id: 130101, total_num: 2, used_num: 2, unlock: true })
            // Qualified owned/placed checkpoint; construction/grid acceptance is
            // not this feature's test and is not replayed from the initial home.
            for (const [guid, offset] of [
                [a, 100],
                [b, 200],
            ])
                home.builds.push({
                    guid,
                    build_id: 130101,
                    build_type: 66,
                    build_level: 1,
                    status: 1,
                    locate: { ...origin, anchor: origin.anchor + offset },
                })
            const pets = createPets(tables, draft, species.id, 2, 1001, (min, max) => (max === undefined ? 0 : min))
            ;[p, q] = pets.map((pet) => pet.guid)
            for (const pet of pets) pet.is_lock = false
        })
        call('EnterHome')
        const id = session.id,
            pet = (guid) => state().pets.find((item) => item.guid === guid),
            placed = (guid) => state().home.builds.find((row) => row.guid === guid),
            link = (guid) => placed(guid)?.pet_show_info?.pet_guid ?? '0'
        const originalPet = structuredClone(pet(p)),
            bag = structuredClone(state().player.sbag_infos)
        const assigned = show(a, p),
            ack = assigned.findIndex((packet) => packet.id === 6198),
            homeIndex = assigned.findIndex((packet) => packet.id === protocol.byName.get('CSProtoHomeSync').id),
            petIndex = assigned.findIndex((packet) => packet.id === protocol.byName.get('CSProtoPetInfoSync').id)
        assert(homeIndex >= 0 && petIndex >= 0 && homeIndex < ack && petIndex < ack)
        assert.deepEqual(decode(assigned[ack]), {})
        assert.equal(link(a), p)
        assert.equal(pet(p).show_build_guid, a)
        assert.deepEqual({ ...pet(p), show_build_guid: 0 }, { ...originalPet, show_build_guid: 0 })
        assert.deepEqual(state().player.sbag_infos, bag)
        const revision = state().homeRevision
        show(a, p)
        assert.equal(state().homeRevision, revision, 'Repeated selection must not move or allocate anything')
        show(b, q)
        show(b, p)
        assert.equal(link(a), '0')
        assert.equal(link(b), p)
        assert.equal(pet(p).show_build_guid, b)
        assert.equal(pet(q).show_build_guid, 0)
        const before = state(),
            publisher = game.packet
        try {
            game.packet = function (name, value, ...args) {
                if (name === 'CSProtoPetInfoSync') throw Error('injected-show-pet-sync')
                return publisher.call(this, name, value, ...args)
            }
            assert.throws(() => show(a, p), /injected-show-pet-sync/)
        } finally {
            game.packet = publisher
        }
        assert.deepEqual(state(), before, 'Both sides of a transfer must roll back when publication fails')
        call('PetStationInHomeHub', { pet_guid: p, type: 0 })
        assert.equal(link(b), '0')
        assert.equal(pet(p).show_build_guid, 0)
        assert.equal(pet(p).work_status, 7)
        assert.throws(
            () => show(a, p),
            (error) => error.code === ErrorCode.PetIsWorking,
        )
        call('PetStationInHomeHub', { pet_guid: p, type: 1 })
        show(a, p)
        call('BuildUnlocate', { guid: a })
        assert.equal(pet(p).show_build_guid, 0)
        assert.equal(state().home.storedBuilds.find((row) => row.guid === a).pet_show_info.pet_guid, '0')
        assert(pet(p), 'Storage must retain the pet itself')
        show(b, q)
        call('DelPet', { pet_list: [q] })
        assert.equal(pet(q), undefined)
        assert.equal(link(b), '0', 'A released pet must not leave a display entity reference')
        show(b, p)
        store.close()
        store = null
        session = {}
        build()
        const restored = enter()
        assert.equal(session.id, id)
        assert.equal(link(b), p)
        assert.equal(pet(p).show_build_guid, b)
        assert(
            restored.some(
                (packet) =>
                    packet.id === protocol.byName.get('CSProtoHomeSync').id &&
                    decode(packet).home_builds.some((row) => row.guid === b && row.pet_show_info?.pet_guid === p),
            ),
        )
        const copied = structuredClone(state()),
            remapped = permanentPetGuid(id, 0x1234)
        migratePetReferences(copied, { [p]: remapped }, protocol)
        assert.equal(copied.home.builds.find((row) => row.guid === b).pet_show_info.pet_guid, remapped)
        assert.equal(copied.pets.find((row) => row.guid === p).show_build_guid, b, 'A building GUID is not a pet GUID')
        assert(petReferenceAllocationFloor(copied, protocol) >= 0x1235)
        assert.throws(
            () => show(0, p),
            (error) => error.code === ErrorCode.HomeBuildGuidInvild,
        )
        store.transact(id, 0, (draft) => {
            draft.pets.find((pet) => pet.guid === p).show_build_guid = a
        })
        const damaged = state()
        assert.throws(
            () => show(b, p),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(state(), damaged, 'A torn relationship must not silently clear another display')
        store.transact(id, 0, (draft) => {
            draft.pets.find((pet) => pet.guid === p).show_build_guid = b
        })
        store.transact(id, 0, (draft) => {
            // Simulate current model eligibility loss without editing any table.
            assert(repairIdleHomePetModelBindings(tables, draft, () => false))
        })
        assert.equal(link(b), '0')
        assert.equal(pet(p).show_build_guid, 0)
        assert.equal(pet(p).config_id, species.id)
    } finally {
        store?.close()
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
        assert(path.basename(directory).startsWith('lurukaps-pet-show-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
