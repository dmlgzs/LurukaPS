import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'
import { assertCurrentTeachingProofCapabilities } from '../src/teaching-kill-conditions.js'
import { currentTeachingReceipt } from '../src/current-teaching-proof.js'
import { teachingConfig } from '../src/teaching.js'
import { ErrorCode } from '../src/error-codes.js'

const profile = {
    fsm: 1010031,
    train: 312,
    hero: 101003,
    scenes: [6273, 6274],
    source: 'b341e67bed3c8a43aa4e45e44e57e3be5bb9379b7234f2179f2eac8577b6ab7e',
}

test('current Hanyouyou teaching consumes actual target damage and the configured zero-unit item skill without delaying its parallel terminal', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.equal(rule.producerContractsRequired, true)
    assert.deepEqual(
        rule.ops.map((op) => [op.kind, op.id, op.executorTypes, op.networkOperations]),
        [
            ['element', 101003033, [14], [1]],
            ['element', 101003110, [14], [1]],
        ],
    )
    const incomplete = structuredClone(rule)
    delete incomplete.ops[1].elementContract
    assert.throws(
        () => currentTeachingReceipt(incomplete, '1', { kind: 'element', element: { uniqueId: '1' } }),
        (error) => error.code === ErrorCode.GameConfig,
    )
    const f = teachingProfileFixture(profile),
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        },
        hit = (id, extra = {}) => f.elementFrame({ id, receiver: 'enemy', executor: 'enemy', ...extra })
    try {
        reject()
        f.dispatch(f.skillFrame(10100312))
        assert.equal(f.proof(), undefined, 'casting alone does not prove a matching injected damage element')
        f.dispatch(f.elementFrame({ id: 101003033 }))
        assert.equal(f.proof(), undefined, 'the authored executor is Monster14')
        f.dispatch(hit(101003033, { operation: 10, uid: 975001 }))
        f.dispatch(hit(101003033, { uid: 975001 }))
        assert.equal(f.proof(), undefined, 'remote state cannot be re-labelled as a fresh local injection')
        const first = hit(101003033)
        f.dispatch(first)
        assert.equal(f.proof().op, 1)
        assert.equal(f.proof().source, profile.source)
        const pending = structuredClone(f.proof())
        f.advance(13000)
        reject()
        f.dispatch(first)
        assert.deepEqual(f.proof(), pending, 'client self-timeouts or an old hit do not complete the other target')
        f.call('SkillStart', {
            unit_id: '0',
            skill: { skill_id: 48012401, index: 0, begin_time: String(f.nowMs()) },
            op_time: String(f.nowMs()),
            verify_info: { source_type: 1, battle_index: '9007199254740997' },
        })
        assert.equal(f.state().combat.skills['local-item:9007199254740997'].skill.skill_id, 48012401)
        assert.deepEqual(f.proof(), pending, 'the item cast itself is not its target hit')
        f.dispatch(hit(101003110))
        assert.equal(f.proof().op, 2)
        // Current node5 starts Wait and StoryKillReq in parallel. There is no
        // extra server wait before accepting this immediate10799 request.
        kill()
        f.call('SkillStop', {
            unit_id: '0',
            skill_id: '48012401',
            op_time: String(f.nowMs()),
            verify_info: { source_type: 1, related_index: '9007199254740997' },
        })
        f.call('EndDungeonScene', { result: 3 })
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(6274)
        assert.throws(() => f.call('EndDungeonScene', { result: 3 }))
        f.killOrdinaryScene()
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        assert.equal(f.tables.get('train_task').find((row) => row.taskid === profile.train).passReward, '')
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
        const changed = Object.create(f.tables)
        changed.indices = new Map()
        changed.get = (name) =>
            name === 'battlefield_item'
                ? f.tables.get(name).map((row) => (row.id === 480124 ? { ...row, skillList: '1#48012501' } : row))
                : f.tables.get(name)
        assert.throws(
            () =>
                assertCurrentTeachingProofCapabilities(changed, teachingConfig(changed, changed.find('dungeon', 5015))),
            (error) => error.code === ErrorCode.FunctionClosed,
            'an actual used item-skill binding change is not an advisory version label',
        )
    } finally {
        f.store.close()
    }
})
