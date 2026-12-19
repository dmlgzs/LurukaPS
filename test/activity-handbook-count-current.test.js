import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { compileCurrentFinishCondition, evaluateCurrentFinishCondition } from '../src/finish-condition-service.js'
import { queryDraft } from '../src/query-draft.js'
import { readDraftField } from '../src/dirty-rows.js'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { preparePetHandbook } from '../src/pet-handbook.js'
import { committedPlayer } from './helpers/committed-player.js'
import { ErrorCode } from '../src/error-codes.js'

const visible = (tables) => tables.get('pet').filter((row) => row.iconographyshow === 1 && row.iconographyTaskId)

test('33001 counts obtained visible book slots once per observation without inventory backfill or editable copies', () => {
    const tables = new Tables(configuration().tables),
        pets = visible(tables).slice(0, 12),
        book = Object.fromEntries(pets.slice(0, 9).map((row) => [row.id, { pet_id: row.id, obtain_count: 99 }])),
        hidden = tables.get('pet').find((row) => row.iconographyshow !== 1)
    assert.equal(pets.length, 12)
    book[pets[9].id] = { pet_id: pets[9].id, report_reward_times: 2 }
    book[pets[10].id] = { pet_id: pets[10].id, report_reward_times: 0 }
    book[pets[11].id] = { pet_id: pets[11].id, had: false, obtain_count: 0 }
    book[4294967295] = { pet_id: 4294967295, obtain_count: 99 }
    if (hidden) book[hidden.id] = { pet_id: hidden.id, obtain_count: 99 }
    let reads = 0
    const draft = queryDraft({
            petHandbook: new Proxy(book, {
                ownKeys(target) {
                    reads++
                    return Reflect.ownKeys(target)
                },
            }),
            recordPets: pets.map((row) => row.id),
            pets: pets.map((row) => ({ config_id: row.id })),
        }),
        state = draft.state,
        facts = new Map(),
        before = readDraftField(state, 'petHandbook'),
        compile = (target) =>
            compileCurrentFinishCondition(tables, `33001|${target}`, {
                scope: 'event-reward',
                activityId: 290001,
                target,
            }),
        evaluate = (target, fresh = facts) =>
            evaluateCurrentFinishCondition(compile(target), { tables, state, activityId: 290001, facts: fresh })
    for (const target of [10, 40, 70, 100, 150, 200]) {
        const result = evaluate(target)
        assert.equal(result.rawValue, 10, 'the vehicle page reads the raw value of its last reward')
        assert.equal(result.complete, target === 10)
    }
    assert.equal(reads, 1, 'all six rewards share one book pass')
    assert.equal(readDraftField(state, 'petHandbook'), before)
    assert(draft.borrowed('petHandbook'))
    assert(draft.borrowed('pets'))
    book[pets[10].id].obtain_count = 1
    assert.equal(evaluate(40, new Map()).rawValue, 11, 'a later observation sees a new eligible acquisition')
    assert.equal(reads, 2)
    assert.equal(compileCurrentFinishCondition(tables, '33001|0', { scope: 'event-reward' }).supported, false)
    book[pets[0].id].pet_id = pets[1].id
    assert.throws(() => evaluate(10, new Map()), { code: ErrorCode.GameConfig })
})

test('current10405 unlocks the vehicle at ten obtained species and rolls back the complete payout on codec failure', () => {
    const dir = fs.mkdtempSync(path.resolve('../work/activity-handbook-count-current-')),
        f = petModelFixture('activity-handbook-count-current', path.join(dir, 'private.sqlite')),
        activity = 290001,
        rows = f.tables.get('game_events_reward').filter((row) => row.groupId === activity),
        reward = rows.find((row) => row.finishCondition === '33001|10'),
        candidates = visible(f.tables)
            .filter((row) => petModelEligibility(f.tables, row.id).eligible)
            .slice(0, 10),
        final = candidates.at(-1),
        claim = () => f.call('ActivityReward', { activity_id: activity, reward_id_list: [reward.id] }),
        saved = () => committedPlayer(f.store, f.session.id),
        activityData = (packets) => {
            const entry = f.protocol.byName.get('CSProtoActivitySync')
            return packets
                .filter((packet) => packet.id === entry.id)
                .flatMap((packet) => f.protocol.decode(entry.rsp, packet.payload).activitys)
                .find((row) => row.id === activity)
        },
        encode = f.protocol.encode
    try {
        assert(reward)
        assert.equal(candidates.length, 10)
        if (f.store.layoutVersion === 5) f.store.setOnline(f.session.id, true, f.session.token)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted post-main admission and nine previously obtained book
            // entries; no new-account story or acquisition matrix is replayed.
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
            f.game.systemUnlocks.prepare(s)
            s.petHandbook = {}
            s.recordPets = candidates.slice(0, 9).map((row) => row.id)
            preparePetHandbook(f.tables, s, { force: true })
            for (const id of s.recordPets) s.petHandbook[id].obtain_count = 1
        })
        assert.throws(claim, { code: ErrorCode.InvalidArgument })
        const packets = f.call('GMCommand', modelCommand('give', [5, final.id, 1])),
            current = activityData(packets)
        assert(current, 'a real current GM gain immediately publishes the activity')
        assert(current.rewards.every((row) => row.val === 10))
        assert.equal(current.rewards.find((row) => row.id === reward.id).state, 1)
        assert.equal(current.rewards.find((row) => row.id === rows.at(-1).id).state, 0)
        f.call('GMCommand', modelCommand('give', [5, final.id, 1]))
        assert.equal(f.state().petHandbook[final.id].obtain_count, 2)
        assert.equal(f.game.activities.condition('33001|200', f.state(), activity), 10)
        const before = structuredClone(f.state()),
            beforeDisk = saved(),
            schema = f.protocol.byName.get('CSProtoActivityReward').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema) {
                intercepted = true
                throw Error('handbook-vehicle-ack-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(claim, /handbook-vehicle-ack-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(saved(), beforeDisk)
        const granted = claim(),
            vehicles = f.state().vehicles,
            sync = f.protocol.byName.get('SCProtoVehicleDataSync'),
            vehicle = vehicles.find((row) => row.conf_id === 500945)
        assert(vehicle, 'the real drop2900001 grants its configured vehicle')
        assert(granted.some((packet) => packet.id === sync.id))
        assert(f.state().activities[activity].claims.includes(reward.id))
        assert.deepEqual(saved().persisted.vehicles, vehicles)
        const next = f.state().nextVehicleGuid
        claim()
        assert.deepEqual(f.state().vehicles, vehicles)
        assert.equal(f.state().nextVehicleGuid, next)
        assert(!f.state().activities[activity].claims.includes(rows.at(-1).id))
    } finally {
        f.protocol.encode = encode
        f.store.close()
        assert(fs.realpathSync(dir).startsWith(fs.realpathSync('../work') + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
