import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import catchPolicy from '../configs/pet-catch-policy.json' with { type: 'json' }
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { modelCommand } from './pet-model-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import {
    captureProbabilityRule,
    captureProbabilityValue,
    captureProbabilityMatches,
    recordCaptureProbability,
} from '../src/capture-probability-progress.js'

test('actual high-probability failure and low-probability success drive15036 through shared finishCondition with atomic receipts', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-probability-goals-')),
        file = path.join(dir, 'only.sqlite')
    const policy = {
        ...catchPolicy,
        strategy: 'current-client',
        currentModel: { ...catchPolicy.currentModel, approved: true },
    }
    let store = new Store(file),
        game = new Game(protocol, store, tables, { clock: () => 1800000000, catchPolicy: policy, rng: () => 0 }),
        session = {},
        seq = 1
    const call = (name, r = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, r) })
    }
    const read = (name, packets) => {
        const e = protocol.byName.get('CSProto' + name),
            p = packets.find((p) => p.id === e.id)
        assert(p, name)
        return protocol.decode(e.rsp, p.payload)
    }
    const state = () => store.load(session.id).state
    const snapshot = () => ({
        state: structuredClone(state()),
        sql: store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        pending: structuredClone([...store.pending]),
    })
    const low = { objectId: 200585, cardId: 1000001, success: true, selector: '2:5:1', goals: [4020001, 4020002] },
        high = { objectId: 4500026, cardId: 1000001, success: false, selector: '1:90:2', goals: [4020003, 4020004] }
    const tokens = (id) => tables.find('achievement', id).finishCondition.split('#').map(Number)
    const capture = (sample, key) =>
        call('CatchPet', {
            tar_id: ((3n << 56n) | BigInt(sample.objectId)).toString(),
            item_id: sample.cardId,
            catch_key: key,
            day_weather: 1,
        })
    try {
        const small = { comparison: 2, threshold: 500, result: 1 },
            large = { comparison: 1, threshold: 9000, result: 2 }
        assert.equal(captureProbabilityMatches(small, 499, true), true)
        assert.equal(captureProbabilityMatches(small, 500, true), false)
        assert.equal(captureProbabilityMatches(large, 9001, false), true)
        assert.equal(captureProbabilityMatches(large, 9000, false), false)
        assert.equal(captureProbabilityMatches(small, 499, false), false)
        call('EnterGame', { open_id: 'capture-probability-goals' })
        for (const id of [...low.goals, ...high.goals]) {
            assert(achievementCatalogue(tables).rules.get(id).supported)
            assert.equal(achievementCatalogue(tables).rules.get(id).sourceKey, 'capture-probability')
            assert.equal(captureProbabilityValue(tables, state(), tokens(id)), 0)
        }
        assert.equal(captureProbabilityRule(tables, [15036, 3, 5, 1, 1]), false)
        store.transact(session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            // Explicit committed-history checkpoint, not nine simulated catches.
            s.captureProbabilityProgress = {
                version: 1,
                ownerId: s.player.basic_info.id,
                revision: 18,
                counts: { '2:5:1': '9', '1:90:2': '9' },
            }
            // A result from before this source existed must never be scanned in.
            s.petCatchCards = {
                60000: {
                    state: 'failed',
                    item_id: high.cardId,
                    target_id: ((3n << 56n) | BigInt(high.objectId)).toString(),
                    result: { success: false, probability: 9450, randRate: 0.945, roll: 9999 },
                },
            }
        })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        call('GMCommand', modelCommand('give', [3, low.cardId, 2]))
        call('GMCommand', modelCommand('give', [3, high.cardId, 2]))
        const results = []
        for (const sample of [high, low]) {
            const id = ((3n << 56n) | BigInt(sample.objectId)).toString(),
                row = tables.find('worldmap_100', sample.objectId),
                xyz = row.position.split('|').map((v) => Math.round(Number(v) * 100)),
                manager = state().player.group_mgrs.find((r) => r.type === 1),
                hero = manager.groups.find((g) => g.id === manager.cur_group).control
            call('StateUpdate', {
                move_msg: {
                    map_id: 100,
                    move: [{ uuid: hero, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
                },
            })
            call('TryCreateWorldObj', { objs: [id] })
            call('GetCatchPetInfo', { tar_id: [id], day_weather: 1, reason: 1 })
            const probability = read(
                'KiboCatchProbability',
                call('KiboCatchProbability', { objId: id, cardId: sample.cardId }),
            ).probability
            assert(
                sample.success ? probability < 500 : probability > 9000 && probability < 10000,
                `real probability ${probability}`,
            )
            const key = read(
                'CatchPetCard',
                call('CatchPetCard', {
                    is_create: true,
                    item_id: sample.cardId,
                    client_param: String(sample.objectId),
                }),
            ).catch_key
            game.rng = (max) => (sample.success ? 0 : max - 1)
            if (!sample.success) {
                const before = snapshot(),
                    encode = protocol.encode
                protocol.encode = function (type, ...args) {
                    if (type === protocol.byId.get(9900).rsp) throw Error('capture-odds-9900-codec')
                    return encode.call(this, type, ...args)
                }
                try {
                    assert.throws(() => capture(sample, key), /capture-odds-9900-codec/)
                } finally {
                    protocol.encode = encode
                }
                assert.deepEqual(snapshot(), before, 'statistic, marker, card result, SQL and pending all roll back')
            }
            const packets = capture(sample, key),
                result = read('CatchPet', packets)
            assert.equal(result.success, sample.success)
            assert.equal(state().captureProbabilityProgress.counts[sample.selector], '10')
            const synced = read('AchievementSync', packets).achievements
            assert(synced.some((r) => r.id === sample.goals[1] && r.finish_time !== '0'))
            for (const goal of sample.goals) {
                assert.equal(captureProbabilityValue(tables, state(), tokens(goal)), 10)
                assert(state().achievements.entries[goal].finishTime > 0)
            }
            const beforeReplay = state().captureProbabilityProgress.revision
            game.rng = () => {
                throw Error('settled card must not reroll')
            }
            assert.equal(read('CatchPet', capture(sample, key)).success, sample.success)
            assert.equal(state().captureProbabilityProgress.revision, beforeReplay)
            const copy = structuredClone(state())
            assert.equal(recordCaptureProbability({ state: copy, tables, id: session.id, now: 1800000000 }, key), false)
            assert.equal(copy.captureProbabilityProgress.revision, beforeReplay)
            call('AchievementReward', { u32: sample.goals[1] })
            const duplicate = read('AchievementReward', call('AchievementReward', { u32: sample.goals[1] }))
            assert.deepEqual(duplicate.rewards, [])
            results.push({ sample, key, result })
        }
        assert.equal(state().captureProbabilityProgress.revision, 20)
        assert.equal(state().petCatchCards[60000].probability_recorded, undefined)
        assert.equal(read('CatchPet', capture(high, 60000)).success, false)
        assert.equal(
            state().captureProbabilityProgress.revision,
            20,
            'an old receipt replay does not backfill the new statistic',
        )
        assert.equal(state().pets.length, 1)
        store.close()
        store = new Store(file)
        game = new Game(protocol, store, tables, {
            clock: () => 1800000000,
            catchPolicy: policy,
            rng: () => {
                throw Error('login must not replay captures')
            },
        })
        session = {}
        call('EnterGame', { open_id: 'capture-probability-goals' })
        assert.deepEqual(state().captureProbabilityProgress.counts, { '2:5:1': '10', '1:90:2': '10' })
        assert.equal(state().captureProbabilityProgress.revision, 20)
        assert.equal(state().petCatchCards[60000].probability_recorded, undefined)
        for (const { sample, key, result } of results) {
            assert.equal(read('CatchPet', capture(sample, key)).guid, result.guid)
            assert.equal(state().achievements.entries[sample.goals[1]].claimed, true)
        }
    } finally {
        store.close()
        assert(
            path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep) &&
                path.basename(dir).startsWith('capture-probability-goals-'),
        )
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
