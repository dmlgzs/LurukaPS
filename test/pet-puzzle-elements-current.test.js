import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { petPuzzleProgressValue, petPuzzleElementValue } from '../src/pet-puzzle-progress.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { achievementCatalogue, observeAchievements } from '../src/achievements.js'
import { compileCurrentFinishCondition, evaluateCurrentFinishCondition } from '../src/finish-condition-service.js'
import policy from '../configs/pet-puzzle-progress-policy.json' with { type: 'json' }

test('element puzzle achievement uses nine explicit root elements and the existing generic AND engine', () => {
    const f = petModelFixture('puzzle-elements-current')
    try {
        const id = 3020038,
            rule = achievementCatalogue(f.tables).rules.get(id),
            location = new WorldObjectCatalog(f.tables).object(100, 400244)
        assert.equal(rule.supported, true, 'current12244 leaves must have an authoritative source')
        assert.equal(rule.conditionProgram.projection, 'all-one-vector')
        for (const text of ['12244#0#1', '12244#999#1', '12244#1#0', '12244#1#1#2'])
            assert.equal(
                compileCurrentFinishCondition(f.tables, text, { scope: 'achievement', target: 1 }).supported,
                false,
            )
        const byElement = new Map()
        for (const attribute of rule.conditionProgram.leaves.map((l) => l.tokens[1])) {
            const row = f.tables
                .get('pet')
                .find(
                    (r) =>
                        r.IsCatch === 1 &&
                        String(r.element).split('|').includes(String(attribute)) &&
                        petModelEligibility(f.tables, r.id).eligible,
                )
            assert(row)
            byElement.set(attribute, f.owned(row.id))
        }
        // Private eight-element checkpoint, not a replay of eight puzzles or
        // inferred history from current inventory. One real root completes it.
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = location.pos
            const facts = {}
            for (const [attribute, pet] of byElement) {
                if (attribute === 1) continue
                const origin = policy.worlds.find((r) => r.attribute === attribute)
                assert(origin)
                facts[`world:${origin.map}:${origin.id}`] = {
                    kind: 'world',
                    mapId: origin.map,
                    objectId: origin.id,
                    blueprint: origin.blueprint,
                    attribute,
                    petGuid: pet.guid,
                    configId: pet.config_id,
                    scope: 'owned',
                    time: 1799999999,
                }
            }
            s.petPuzzleProgress = { version: 1, revision: 8, facts }
            observeAchievements(f.tables, s, 1800000000)
        })
        const current = structuredClone(f.state().petPuzzleProgress)
        let scans = 0
        current.facts = new Proxy(current.facts, {
            ownKeys(rows) {
                scans++
                return Reflect.ownKeys(rows)
            },
        })
        const observed = { petPuzzleProgress: current },
            shared = new Map()
        const count = (s) => petPuzzleProgressValue(f.tables, s, [12048, 0, 0, 20], shared)
        assert.equal(count(observed), 8)
        assert.equal(petPuzzleElementValue(f.tables, observed, [12244, 2, 1], shared), 1)
        assert.equal(scans, 1)
        assert.equal(count({}), 0)
        assert.equal(count(observed), 8)
        const initial = f.state().achievements.entries[id]
        assert.equal(initial.value, 8)
        assert.deepEqual(initial.leafCounts, [0, 1, 1, 1, 1, 1, 1, 1, 1])
        assert.equal(initial.finishTime, 0)
        const pet = byElement.get(1),
            request = {
                obj: { obj_id: location.row.id, complete: true, state_data: { step: 1, complete: true } },
                ext_context: { ext_type: 1, ext_uint32_1: 1, ext_uint64_1: pet.guid },
            }
        const encode = f.protocol.encode.bind(f.protocol),
            type = f.protocol.byId.get(9133).rsp,
            before = structuredClone(f.state())
        try {
            f.protocol.encode = (name, value) => {
                if (name === type) throw Error('element-puzzle-ack-failed')
                return encode(name, value)
            }
            assert.throws(() => f.call('WorldObjInteract', { objs: [request] }), /element-puzzle-ack-failed/)
            assert.deepEqual(f.state(), before, 'completion, rewards and achievement roll back together')
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('WorldObjInteract', { objs: [request] }),
            syncIndex = packets.findIndex((p) => p.id === 9900)
        assert(syncIndex >= 0 && syncIndex < packets.findIndex((p) => p.id === 9133))
        const sync = f.protocol.decode(f.protocol.byId.get(9900).rsp, packets[syncIndex].payload)
        assert.deepEqual(sync.achievements.find((row) => row.achievement_id === id).count, Array(9).fill(1))
        const saved = f.state().achievements.entries[id]
        assert.equal(saved.value, 9)
        assert.deepEqual(saved.leafCounts, [1, 1, 1, 1, 1, 1, 1, 1, 1])
        assert(saved.finishTime > 0)
        const facts = structuredClone(f.state().petPuzzleProgress)
        f.call('WorldObjInteract', { objs: [request] })
        assert.deepEqual(f.state().petPuzzleProgress, facts)
        const points = f.state().achievements.lastAwardPoint
        const reward = f.call('AchievementReward', { u32: id }).find((p) => p.id === 9902)
        assert(reward)
        assert.deepEqual(f.protocol.decode(f.protocol.byId.get(9902).rsp, reward.payload).rewards, [])
        assert(f.state().achievements.entries[id].claimed)
        const player = structuredClone(f.state().player)
        f.call('AchievementReward', { u32: id })
        assert.deepEqual(f.state().player, player)
        assert.equal(f.state().achievements.lastAwardPoint, points)
        const session = {}
        f.call('EnterGame', { open_id: f.name }, session)
        assert.deepEqual(f.state().petPuzzleProgress, facts)
        assert(f.state().achievements.entries[id].claimed)
        // A count of nine, without element context, cannot manufacture nine
        // element facts. Existing completed receipts are retained separately.
        const empty = structuredClone(f.state())
        delete empty.petPuzzleProgress
        empty.achievements.entries[id] = { value: 9, finishTime: 0, claimed: false }
        observeAchievements(f.tables, empty, 1800000000)
        assert.equal(empty.achievements.entries[id].value, 0)
        assert.deepEqual(empty.achievements.entries[id].leafCounts, Array(9).fill(0))
        const evaluated = evaluateCurrentFinishCondition(rule.conditionProgram, {
            tables: f.tables,
            state: empty,
            now: 1800000000,
        })
        assert.equal(evaluated.complete, false)
        const sameElement = structuredClone(empty),
            factsInOneElement = {}
        for (const origin of policy.worlds.filter((row) => row.attribute === 1).slice(0, 9))
            factsInOneElement[`world:${origin.map}:${origin.id}`] = {
                kind: 'world',
                mapId: origin.map,
                objectId: origin.id,
                blueprint: origin.blueprint,
                attribute: 1,
                petGuid: pet.guid,
                configId: pet.config_id,
                scope: 'owned',
                time: 1799999999,
            }
        assert.equal(Object.keys(factsInOneElement).length, 9)
        sameElement.petPuzzleProgress = { version: 1, revision: 9, facts: factsInOneElement }
        observeAchievements(f.tables, sameElement, 1800000000)
        assert.equal(sameElement.achievements.entries[id].value, 1, 'nine roots of one element satisfy only one leaf')
        assert.deepEqual(sameElement.achievements.entries[id].leafCounts, [1, 0, 0, 0, 0, 0, 0, 0, 0])
    } finally {
        f.store.close()
    }
})
