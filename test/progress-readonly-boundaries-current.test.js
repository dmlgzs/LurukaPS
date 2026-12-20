import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { queryDraft } from '../src/query-draft.js'
import { publishRows } from '../src/dirty-rows.js'
import { hasPetDraft, editPet } from '../src/roster-draft.js'
import { homeKiboProgressValue } from '../src/home-kibo-progress.js'
import { homeHubStationPets } from '../src/home-hub.js'
import { battleMessageCount } from '../src/battle-message-events.js'
import { permanentPetGuid } from '../src/pet-guid.js'

const freeze = (value) => {
    if (value && typeof value === 'object') {
        for (const child of Object.values(value)) freeze(child)
        Object.freeze(value)
    }
    return value
}
test('home membership and permanent message reads preserve local barriers and see subsequent private replacements', () => {
    const tables = new Tables(configuration().tables),
        block = tables.get('home_block').find((row) => row.blockType === 2).id,
        capacity = Number(tables.get('game').find((row) => row.title === 'HOME_PET_RANCH_PRODUCE_ATTRIBUTE').value),
        worker = permanentPetGuid(1, 1),
        producer = permanentPetGuid(1, 2),
        proof = {
            origin: 'LOCAL_CLIENT_CONTRACT',
            map_id: 100,
            object_id: 600003,
            battle_fsm_type: 1,
            generation: 1,
            runtime_epoch: 1,
            task_id: 106002,
            node_id: 1,
            asset_sha256: 'a'.repeat(64),
            time: 1,
        },
        base = freeze({
            pets: [
                { guid: worker, type: 1, work_status: 1 },
                { guid: producer, type: 1, work_status: 6, work_build: block, capacity_id: capacity },
            ],
            home: {
                stationPets: [worker, producer],
                ranches: { [block]: { block_id: block, product_pets: [{ slot: 1, pet_guid: producer }] } },
            },
            battleMessageProgress: { version: 1, values: { 3003: 1 }, sources: { 3003: proof } },
        })
    publishRows(base.pets)
    const draft = queryDraft(base, true, true),
        count = (mode) => homeKiboProgressValue(tables, draft.state, [12070, mode, 1])
    assert.equal(count(1), 1)
    assert.equal(count(2), 1)
    assert.equal(battleMessageCount(draft.state, 3003), 1)
    assert.equal(battleMessageCount(draft.state, 3004), 0)
    assert.deepEqual(
        {
            petsManaged: hasPetDraft(draft.state),
            homeBorrowed: draft.borrowed('home'),
            messageBorrowed: draft.borrowed('battleMessageProgress'),
        },
        { petsManaged: true, homeBorrowed: true, messageBorrowed: true },
    )
    const ids = homeHubStationPets(draft.state)
    ids.push('0')
    assert.deepEqual(base.home.stationPets, [worker, producer], 'returned membership must remain a private array')
    editPet(draft.state, worker).work_status = 0
    assert.equal(count(1), 0)
    assert.equal(base.pets[0].work_status, 1)
    draft.state.home = { ...base.home, stationPets: [] }
    assert.equal(count(1), 0)
    assert.equal(count(2), 1)
    draft.state.battleMessageProgress = {
        version: 1,
        values: { 3003: 1, 3004: 1 },
        sources: { 3003: proof, 3004: { ...proof, object_id: 600004 } },
    }
    assert.equal(battleMessageCount(draft.state, 3004), 1)
    assert.equal(base.battleMessageProgress.values[3004], undefined)
    delete draft.state.battleMessageProgress.sources[3004]
    assert.throws(() => battleMessageCount(draft.state, 3003), /permanent source receipt is malformed/)
})
