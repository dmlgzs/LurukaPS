import test from 'node:test'
import assert from 'node:assert/strict'
import { puzzleFixture, puzzlePolicy, puzzleTables, registerPuzzleTrial } from './pet-puzzle-progress-fixture.js'
import { petPuzzleContextActor } from '../src/pet-puzzle-progress.js'

test('current 5987 registration then isolated map102 9133 seals a temporary pet puzzle once and retains it after trial exit', () => {
    const f = puzzleFixture('puzzle-real-trial-source', ':memory:', false)
    try {
        registerPuzzleTrial(f)
        const pet = f.state().trialGroup.pets[0]
        const entries = puzzlePolicy.worlds.filter((r) => r.map === 102)
        assert.equal(entries.length, 2)
        const context = { ext_type: 1, ext_uint32_1: entries[0].attribute, ext_uint64_1: pet.guid }
        assert.ok(
            String(puzzleTables.find('pet', pet.config_id).element)
                .split('|')
                .map(Number)
                .includes(context.ext_uint32_1),
        )
        assert.equal(petPuzzleContextActor(puzzleTables, f.state(), context)?.scope, 'registered-temporary')
        const wrongOwner = structuredClone(f.state())
        wrongOwner.trialGroup.pets[0].hero_id = '0'
        assert.equal(petPuzzleContextActor(puzzleTables, wrongOwner, context), null)
        // Map 104 has no marked puzzle. Use the existing map 102 checkpoint
        // for the interaction only, without claiming this is a story route.
        f.finishWorld(entries[0], context)
        assert.equal(f.state().petPuzzleProgress.revision, 1)
        assert.equal(f.state().petPuzzleProgress.facts[`world:102:${entries[0].id}`].scope, 'registered-temporary')
        f.call('TrialGroupChange', { open: false, force: true })
        const ledger = f.state().petPuzzleProgress
        f.finishWorld(entries[1], context)
        assert.deepEqual(f.state().petPuzzleProgress, ledger)
        assert.equal(f.state().worldObjects[`102:${entries[1].id}`].complete, true)
    } finally {
        f.close()
    }
})
