import test from 'node:test'
import assert from 'node:assert/strict'
import { isPlayerDamageSource, playerDamageSourceMatcher } from '../src/damage-owner.js'
import { indexRoster } from '../src/roster-index.js'
import { managePets, hasPetDraft } from '../src/roster-draft.js'
import { actor } from '../src/handlers/combat.js'

test('battle ownership reads indexed actors without opening the pet draft', () => {
    const guid = '146262980961501189'
    let reads = 0
    const value = Object.freeze({
        get guid() {
            reads++
            return guid
        },
    })
    const pets = Object.freeze([value])
    indexRoster({ value: pets, rows: new Map([[guid, { value, ordinal: 0 }]]) })
    const state = { player: { heros_info: { heros: [] } }, pets, combat: { summons: { child: { owner_id: guid } } } }
    managePets(state, () => assert.fail('read-only actor lookup copied pets'))
    assert.equal(actor({ state }, guid), guid)
    assert.equal(isPlayerDamageSource(state, 'child'), true)
    const source = playerDamageSourceMatcher(state)
    assert.equal(source('child'), true)
    assert.equal(source('missing'), false)
    assert(hasPetDraft(state))
    assert.equal(reads, 0)
    state.pets = [{ guid: 500752 }]
    const next = playerDamageSourceMatcher(state)
    assert.equal(next('child'), false)
    assert.equal(next('500752'), true)
})

test('damage attribution follows owned Kibo GUIDs and summon owners, not a type-bit whitelist', () => {
    const state = {
        player: { heros_info: { heros: [{ guid: '72521454800863233' }] } },
        pets: [{ guid: '146262980961501189' }, { guid: '500752' }],
        trialGroup: { pets: [{ guid: 'trial-pet' }], heroes: [] },
        combat: {
            summons: {
                petSummon: { owner_id: '500752' },
                child: { owner_id: 'petSummon' },
                enemySummon: { owner_id: '216172782114983826' },
                a: { owner_id: 'b' },
                b: { owner_id: 'a' },
            },
        },
    }
    const currentReport = playerDamageSourceMatcher(state)
    for (const id of ['72521454800863233', '146262980961501189', '500752', 'trial-pet', 'petSummon', 'child']) {
        assert.equal(isPlayerDamageSource(state, id), true, id)
        assert.equal(currentReport(id), true, id)
    }
    for (const id of ['0', 'enemySummon', '216172782114983826', 'a', 'unowned']) {
        assert.equal(isPlayerDamageSource(state, id), false, id)
        assert.equal(currentReport(id), false, id)
    }
    state.combat.summons.petSummon.owner_id = '216172782114983826'
    assert.equal(currentReport('child'), false, 'the batch roster cache must not cache mutable owner links')
})
