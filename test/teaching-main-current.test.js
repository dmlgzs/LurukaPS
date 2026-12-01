import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'
import { heroModules } from '../src/battle.js'
import { currentTeachingReceipt } from '../src/current-teaching-proof.js'
import { assertCurrentTeachingProofCapabilities } from '../src/teaching-kill-conditions.js'
import { teachingConfig } from '../src/teaching.js'
import { ErrorCode } from '../src/error-codes.js'
import { activeFormationManager } from '../src/trial-actors.js'

// Current heroType2 uses the table's fixed male prototype even when the
// account's avatar is female. This is one route, not a gender matrix.
const profile = {
    fsm: 1990011,
    train: 306,
    hero: 199001,
    scenes: [6261, 6262],
    source: '453e475fec3ba30a55bf41ba30e3b3ab815e8c1e5122407345d32588d86c36be',
}

test('current main-avatar teaching counts two real derived casts, bound trial-pet resonance and the actual published slot4 skill', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm),
        second = current.profiles.find((row) => row.battleFsmType === 1990021)
    assert.deepEqual(second.ops, rule.ops, 'both actual authored entries project to the same observed sequence')
    assert.equal(second.sourceSha256, '7765e5409bb43f534bcb3d29cc4c369857142e6b50fa188487ca6e344aba2025')
    assert.equal(rule.ops[3].elementContract.elementType, 15)
    assert.deepEqual(rule.ops[3].networkOperations, [1, 7])
    assert.deepEqual(rule.ops[4], { kind: 'skill-slot', slot: 4, count: 1, stage: 2, challengeId: 19900113 })
    const missing = structuredClone(rule)
    delete missing.ops[3].elementContract
    assert.throws(
        () => currentTeachingReceipt(missing, '1', { kind: 'element', element: { uniqueId: '1' } }),
        (error) => error.code === ErrorCode.GameConfig,
    )
    const f = teachingProfileFixture(profile),
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        },
        skills = heroModules(f.tables, f.state(), f.actor()).modules.flatMap((m) =>
            m.sub_modules.flatMap((s) => s.skills?.skills ?? []),
        ),
        heavyId = [19900110, 19900210].find((id) => skills.some((skill) => skill.skill_id === id)),
        slot4 = skills.find((skill) => skill.skill_slot === 4)
    try {
        assert(heavyId && slot4)
        assertCurrentTeachingProofCapabilities(f.tables, teachingConfig(f.tables, f.tables.find('dungeon', 5024)))
        const changed = Object.create(f.tables)
        changed.indices = new Map()
        changed.get = (name) =>
            name === 'pet_customized'
                ? f.tables
                      .get(name)
                      .map((row) => (row.id === 201 ? { ...row, signatureSkillList: '1#50037001#0' } : row))
                : f.tables.get(name)
        assert.throws(
            () =>
                assertCurrentTeachingProofCapabilities(changed, teachingConfig(changed, changed.find('dungeon', 5009))),
            (error) => error.code === ErrorCode.FunctionClosed,
            'an actual used pet skill binding change must remain a capability failure',
        )
        reject()
        const first = f.skillFrame(heavyId, 1)
        f.dispatch(first)
        assert.equal(f.proof().op, 1)
        f.dispatch(first)
        assert.equal(f.proof().op, 1)
        f.advance(1)
        f.dispatch(f.skillFrame(heavyId, 1))
        assert.equal(f.proof().op, 3)
        f.advance(2000)
        const pet = f.state().trialGroup.pets.find((p) => p.customized_id === 201)
        assert(pet && pet.hero_id === f.actor().guid)
        f.store.transact(f.state().player.basic_info.id, 0, (state) => {
            const manager = activeFormationManager(state)
            for (const group of manager.groups)
                for (const slot of group.heros) if (slot.hero_id === pet.hero_id) slot.pet_id = '0'
        })
        f.dispatch(f.elementFrame({ id: 750 }))
        assert.equal(f.proof().op, 3, 'an unbound temporary pet is not the authored producer')
        f.store.transact(f.state().player.basic_info.id, 0, (state) => {
            const manager = activeFormationManager(state)
            for (const group of manager.groups)
                for (const slot of group.heros) if (slot.hero_id === pet.hero_id) slot.pet_id = pet.guid
        })
        f.dispatch(f.elementFrame({ id: 750, executor: 'enemy' }))
        f.dispatch(f.elementFrame({ id: 750, operation: 10, uid: 980001 }))
        f.dispatch(f.elementFrame({ id: 750, uid: 980001 }))
        assert.equal(f.proof().op, 3)
        const resonance = f.elementFrame({ id: 750, operation: 7 })
        f.dispatch(resonance)
        assert.equal(f.proof().op, 4)
        const observed = structuredClone(f.proof())
        f.dispatch(resonance)
        assert.deepEqual(f.proof(), observed)
        f.reconnect()
        f.dispatch(f.skillFrame(heavyId, 1))
        assert.equal(f.proof().op, 4, 'the stale SkillId in the slot4 node is not an exact-skill predicate')
        // Actual SendSkillStart omits slot; different skills may also share a
        // millisecond. Use the native shape instead of inventing a slot hint.
        f.dispatch(f.skillFrame(slot4.skill_id))
        assert.equal(f.proof().op, rule.ops.length)
        f.advance(3999)
        reject()
        f.advance(1)
        kill()
        f.call('EndDungeonScene', { result: 3 })
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(profile.scenes[1])
        assert.throws(() => f.call('EndDungeonScene', { result: 3 }))
        f.killOrdinaryScene()
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
    } finally {
        f.store.close()
    }
})
