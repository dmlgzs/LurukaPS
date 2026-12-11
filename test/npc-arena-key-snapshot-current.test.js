import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { arenaPetAttributes } from '../src/kibo-arena-attributes.js'
import { initializeNpcDuelBattle } from '../src/npc-kibo-battle.js'
import { savedPetNumericGrade, snapshotNpcArenaKey } from '../src/npc-arena-key-snapshot.js'

const tables = new Tables(configuration().tables)
function info(config, guid, trial = false) {
    return {
        pet_guid: { guid, id: guid, is_trial: trial },
        pet_conf_id: config,
        pet_lv: 1,
        ...arenaPetAttributes(tables, config, 1),
    }
}

test('arena key uses saved wire-visible numeric grade, not local recalculation, letter rank or a matching trial species', () => {
    const state = {
        pets: [
            { guid: '111', config_id: 500399, grade: 100 },
            { guid: '222', config_id: 500932, grade: 200 },
        ],
    }
    const entries = [info(500399, '111'), info(500932, '222'), info(500932, '333', true)]
    const before = structuredClone(state)
    const key = snapshotNpcArenaKey(tables, state, entries)
    assert.equal(key.status, 'selected')
    assert.equal(key.source_guid, '222')
    assert.deepEqual(
        key.candidates.map((c) => c.grade),
        [100, 200, 0],
    )
    assert.equal(key.candidates[2].grade_source, 'client-trial-initial-zero')
    assert.deepEqual(state, before)
    state.pets[1].grade = undefined
    assert.equal(snapshotNpcArenaKey(tables, state, entries).status, 'missing-score')
    assert.equal(savedPetNumericGrade({ grade: '4294967295' }), 0xffffffff)
    assert.equal(savedPetNumericGrade({ grade: -1 }), null)
})

test('arena initialization snapshots the selection once and duplicate loading never changes it after profile edits', () => {
    const state = {
        player: { basic_info: { id: 1 } },
        world: { map_id: 1052 },
        multiCampaign: { duel_id: 501, map_id: 1052, start_time: 100 },
        pets: [
            { guid: '111', config_id: 500399, grade: 100 },
            { guid: '222', config_id: 500932, grade: 200 },
        ],
    }
    const attributes = {
        hero_info: { hero_guid: '123', skills: [] },
        infos: [info(500399, '111'), info(500932, '222')],
    }
    const run = initializeNpcDuelBattle(tables, state, attributes, 100)
    assert.equal(run.key_selection.source_guid, '222')
    state.pets[0].grade = 99999
    assert.equal(initializeNpcDuelBattle(tables, state, attributes, 101), run)
    assert.equal(run.key_selection.source_guid, '222')
})
