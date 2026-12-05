import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { createPets } from '../src/pets.js'
import { registerPetMutations } from '../src/handlers/pet-mutation.js'
import { mutationPolicy } from '../src/pet-mutation-policy.js'
import { journeyModel, journeyLedger, journeyUnlocked } from '../src/journey.js'
import { mutationChoiceValue, recordMutationChoice } from '../src/mutation-choice-progress.js'

function connect(name, file) {
    const f = achievementFixture(name, file)
    assert.equal(f.game.handlers.has(6539), false)
    assert.equal(f.game.handlers.has(6544), false)
    registerPetMutations(
        (name, handler) => {
            const entry = f.protocol.byName.get('CSProto' + name)
            assert(!f.game.handlers.has(entry.id))
            f.game.handlers.set(entry.id, handler)
        },
        f.tables,
        { privateEnabled: true },
    )
    f.game.rng = () => 0
    return f
}

test('private current choices count each successful pending resolution once out of order, update journey and rollback without releasing mutation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutation-choice-progress-')),
        file = path.join(dir, 'private.sqlite'),
        name = 'mutation-choice-progress-current'
    const previousRewardLog = process.env.LURUKAPS_REWARD_SOURCE_LOG
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'reward-warnings.jsonl')
    let f, ids
    const state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        pending = (id) => state().petMutation.pets[id].pending,
        generate = (id) => f.call('UseMutationTimes', { pet_guid: id }),
        choose = (id, is_accept) => f.call('ChoseMutation', { pet_guid: id, is_accept }),
        count = () => mutationChoiceValue(state())
    try {
        f = connect(name, file)
        assert.equal(mutationPolicy().runtimeEnabled, false)
        const model = journeyModel(f.tables),
            goals = model.targets.filter((r) => r.tokens[0] === 12240),
            first = goals.find((r) => r.targetParam === 1)
        assert.deepEqual(
            goals.map((r) => r.targetParam).toSorted((a, b) => a - b),
            [1, 5, 10],
        )
        assert(goals.every((r) => r.supported))
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [107002] })
            ids = createPets(f.tables, s, 500001, 2, 1001, () => 0).map((p) => {
                assert.equal(p.gene_infos.length, 8)
                p.mutation_times = 3 // Trusted existing credits, not a new paid-source test.
                return p.guid
            })
            s.clientBehaviour = [{ key: 12240, args: [100], time: 1799999999 }]
        })
        assert.equal(count(), 0)
        assert.equal(
            state().mutationChoiceProgress,
            undefined,
            'old telemetry and inventory do not create choice history',
        )
        generate(ids[0])
        generate(ids[1])
        const older = pending(ids[0]).generation,
            newer = pending(ids[1]).generation
        assert(BigInt(newer) > BigInt(older))
        assert.equal(count(), 0, 'a proposal is not a completed choice')
        const before = state(),
            disk = sql(),
            encode = f.protocol.encode,
            sync = f.protocol.byName.get('SCProtoJourneySync')
        let intercepted = false
        f.protocol.encode = function (type, data, ...args) {
            if (
                type === sync.rsp &&
                data.journey_target?.some(
                    (r) => r.target_id === first.id && r.target_progress?.some((p) => p.condition_val === 1),
                )
            ) {
                intercepted = true
                throw Error('mutation-choice-journey-codec')
            }
            return encode.call(this, type, data, ...args)
        }
        try {
            assert.throws(() => choose(ids[1], false), /mutation-choice-journey-codec/)
            assert(intercepted)
            assert.deepEqual(state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const frames = choose(ids[1], false),
            stored = state().petMutation.pets[ids[1]].resolutions[newer]
        assert.equal(count(), 1)
        assert.equal(stored.kind, 'retained')
        assert.equal(stored.choice_progress_v1, 'counted')
        assert.equal(state().journey.targets[first.id].complete, true)
        assert(frames.findIndex((p) => p.id === sync.id) < frames.findIndex((p) => p.id === 6544))
        const owner = model.byTask.get(model.owner.get(first.id))
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted previously paid journey cards qualify this one current
            // panel. This is not natural earning/replay of their prerequisites.
            const ledger = journeyLedger(s),
                seen = new Set()
            const qualify = (task) => {
                if (seen.has(task.id)) return
                seen.add(task.id)
                for (const [kind, id] of task.unlockRules) {
                    assert([12096, 12098].includes(kind))
                    const previous = model.byTask.get(id)
                    assert(previous)
                    if (kind === 12096) {
                        qualify(previous)
                        for (const targetId of previous.ids)
                            ledger.targets[targetId] = {
                                value: model.byTarget.get(targetId).targetParam,
                                complete: true,
                                claimed: true,
                            }
                    }
                    ledger.tasks[id] = { claimed: true }
                }
            }
            qualify(owner)
            ledger.targetRevision++
            ledger.claimRevision++
        })
        assert(journeyUnlocked(model, state(), owner))
        f.call('JourneyTaskFinish', { u32s: [owner.id] })
        assert.equal(state().journey.targets[first.id].claimed, true)
        const paidBag = structuredClone(state().player.sbag_infos)
        f.call('JourneyTaskFinish', { u32s: [owner.id] })
        assert.deepEqual(state().player.sbag_infos, paidBag)
        assert.throws(() => choose(ids[1], false), /no mutation proposal/)
        assert.equal(count(), 1)
        const replay = structuredClone(state())
        assert.equal(recordMutationChoice(replay, replay.petMutation.pets[ids[1]].resolutions[newer]), false)
        assert.equal(replay.mutationChoiceProgress.count, 1)
        choose(ids[0], true)
        assert.equal(count(), 2, 'older pending generations remain countable after a newer pet resolves')
        assert.equal(state().petMutation.pets[ids[0]].resolutions[older].kind, 'accepted')
        f.store.transact(f.session.id, 0, (s) => {
            s.mutationChoiceProgress = { version: 1, count: 4, revision: 4 }
        })
        generate(ids[0])
        choose(ids[0], false)
        assert.equal(count(), 5)
        assert.equal(state().journey.targets[goals.find((r) => r.targetParam === 5).id].complete, true)
        f.store.transact(f.session.id, 0, (s) => {
            s.mutationChoiceProgress = { version: 1, count: 9, revision: 9 }
        })
        generate(ids[1])
        choose(ids[1], false)
        assert.equal(count(), 10)
        assert.equal(state().journey.targets[goals.find((r) => r.targetParam === 10).id].complete, true)
        const completed = goals.map((r) => structuredClone(state().journey.targets[r.id]))
        f.store.close()
        f = connect(name, file)
        assert.equal(count(), 10)
        assert.deepEqual(
            goals.map((r) => state().journey.targets[r.id]),
            completed,
        )
        generate(ids[0])
        const finalGeneration = pending(ids[0]).generation
        f.store.transact(f.session.id, 0, (s) => {
            s.mutationChoiceProgress.version = 9
        })
        const unknown = structuredClone(state().mutationChoiceProgress)
        choose(ids[0], false)
        assert.equal(pending(ids[0]), null)
        assert.equal(
            state().petMutation.pets[ids[0]].resolutions[finalGeneration].choice_progress_v1,
            'skipped-unverifiable-statistics',
        )
        assert.deepEqual(state().mutationChoiceProgress, unknown)
        assert.deepEqual(
            goals.map((r) => state().journey.targets[r.id]),
            completed,
        )
        assert.equal(mutationPolicy().runtimeEnabled, false)
    } finally {
        f?.store.close()
        if (previousRewardLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousRewardLog
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
