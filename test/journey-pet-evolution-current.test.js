import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { petEvolutionProgressValue } from '../src/pet-evolution-progress.js'
import { observeJourney } from '../src/journey.js'

test('current6510 completes12026 from a successful evolution receipt, not a granted evolved form or rank, atomically before callback', () => {
    const f = petModelFixture('journey-pet-evolution-current'),
        rule = f.tables.get('pet_rank').find((r) => r.petId === 500002),
        evolved = f.owned(rule.nextPetId),
        pet = f.owned(rule.petId),
        target = 4060101,
        entry = f.protocol.byName.get('CSProtoRankUpPet'),
        encode = f.protocol.encode.bind(f.protocol),
        value = (s = f.state()) => petEvolutionProgressValue(f.tables, s, [12026, 0, 1])
    try {
        f.store.transact(f.session.id, 0, (s) => {
            // Current level checkpoint, not played leveling or an evolution.
            s.pets.find((p) => p.guid === pet.guid).lv = rule.levelNeed
            s.pets.find((p) => p.guid === evolved.guid).rank = 2
        })
        assert.equal(value(), 0)
        assert.equal(f.state().journey.targets[target]?.complete ?? false, false)
        const before = structuredClone(f.state())
        try {
            f.protocol.encode = (name, data) => {
                if (name === entry.rsp) throw Error('evolution progress ack codec')
                return encode(name, data)
            }
            assert.throws(() => f.call('RankUpPet', { u64: pet.guid }), /evolution progress ack codec/)
            assert.deepEqual(f.state(), before)
        } finally {
            f.protocol.encode = encode
        }
        const unproven = structuredClone(f.state())
        unproven.journey.targets[target] = { value: 1, complete: false, claimed: false }
        observeJourney(f.tables, unproven, [12026], 1800000000)
        assert.equal(unproven.journey.targets[target].value, 0, 'an old unfinished scalar is not an operation receipt')
        f.store.transact(f.session.id, 0, (s) => {
            s.journey.targets[target] = { value: 1, complete: false, claimed: false }
        })
        const frames = f.call('RankUpPet', { u64: pet.guid }),
            syncId = f.protocol.byName.get('SCProtoJourneySync').id,
            sync = frames.find((p) => p.id === syncId),
            decoded = f.protocol.decode('SCJourneySync', sync.payload),
            savedPet = f.state().pets.find((p) => p.guid === pet.guid)
        assert.equal(savedPet.config_id, rule.nextPetId)
        assert.equal(value(), 1)
        assert.equal(f.state().petEvolutionHistory[pet.guid].length, 1)
        assert.equal(decoded.journey_target.find((r) => r.target_id === target).target_reward_status, 1)
        assert(frames.indexOf(sync) < frames.findIndex((p) => p.id === entry.id))
        const old = structuredClone(f.state())
        old.pets = []
        assert.equal(value(old), 1, 'actual operation history survives absence of the owned actor')
        old.petEvolutionHistory['0' + pet.guid] = structuredClone(old.petEvolutionHistory[pet.guid])
        assert.equal(value(old), 1, 'an alias is not another operation')
        old.petEvolutionHistory['999'] = [{ from: 0, to: 0, time: 0 }]
        assert.equal(value(old), 1, 'unproven unrelated archive does not block the valid fact')
        old.petEvolutionHistory[pet.guid].push({ ...old.petEvolutionHistory[pet.guid][0] })
        assert.equal(value(old), 2, 'timestamps do not replace successful operation entries')
        assert.equal(petEvolutionProgressValue(f.tables, old, [12026, 1, 1]), null)
        f.store.flushPending()
        const persisted = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        )
        assert.equal(persisted.journey.targets[target].complete, true)
        const history = structuredClone(f.state().petEvolutionHistory)
        f.call('EnterGame', { open_id: 'journey-pet-evolution-current' }, {})
        assert.deepEqual(f.state().petEvolutionHistory, history)
        assert.equal(f.state().journey.targets[target].complete, true)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
