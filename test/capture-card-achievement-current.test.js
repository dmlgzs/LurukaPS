import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { achievementLedger, achievementPoints, achievementCatalogue } from '../src/achievements.js'
import { captureCardProgressValue } from '../src/capture-card-progress.js'

test('actual paid catch card and original species qualify once and survive release, replay and cold login', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-catch-card-goal-')), 'private.sqlite'),
        name = 'capture-card-achievement-current'
    let f = petModelFixture(name, file)
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, 1000001, 1]))
        f.call('GMCommand', modelCommand('give', [3, 1000005, 1]))
        const goal = f.tables.get('achievement').find((r) => r.finishCondition === '15084#1000005#500024#1'),
            value = () => achievementLedger(f.state()).entries[goal.id]?.value ?? 0,
            decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
            prepare = (objectId, cardId) => {
                const uuid = ((3n << 56n) | BigInt(objectId)).toString(),
                    row = f.tables.find('worldmap_100', objectId),
                    manager = f.state().player.group_mgrs.find((r) => r.type === 1),
                    hero = manager.groups.find((r) => r.id === manager.cur_group).control,
                    xyz = row.position.split('|').map((n) => Math.round(Number(n) * 100))
                f.call('StateUpdate', {
                    move_msg: {
                        map_id: 100,
                        move: [{ uuid: hero, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
                    },
                })
                f.call('TryCreateWorldObj', { objs: [uuid] })
                f.call('GetCatchPetInfo', { tar_id: [uuid], day_weather: 1, reason: 1, pet_len_id: 7 })
                const packets = f.call('CatchPetCard', {
                        is_create: true,
                        item_id: cardId,
                        client_param: String(objectId),
                    }),
                    key = decode(
                        packets.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPetCard').id),
                    ).catch_key
                return { tar_id: uuid, item_id: cardId, catch_key: key, day_weather: 1 }
            }
        assert(goal)
        const firstRequest = prepare(4500011, 1000001),
            firstPackets = f.call('CatchPet', firstRequest),
            first = decode(firstPackets.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id))
        assert.equal(first.success, true)
        assert.equal(f.state().pets.find((p) => p.guid === first.guid).config_id, 500024)
        assert.equal(value(), 0, 'correct species with another actual paid card does not qualify')
        const request = prepare(4500012, 1000005),
            before = f.state(),
            disk = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            points = achievementPoints(f.tables, before),
            originalEncode = f.protocol.encode,
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === schema) throw Error('capture-card-goal-codec')
                return originalEncode.call(this, type, ...args)
            }
            assert.throws(() => f.call('CatchPet', request), /capture-card-goal-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                disk,
            )
        } finally {
            f.protocol.encode = originalEncode
        }
        const packets = f.call('CatchPet', request),
            result = decode(packets.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id)),
            sync = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert(result.success)
        assert(achievementCatalogue(f.tables).rules.get(goal.id).supported)
        assert.equal(f.state().petCaptureResults[request.tar_id].item_id, 1000005)
        assert.equal(f.state().petCaptureResults[request.tar_id].pet_id, 500024)
        assert.equal(value(), 1)
        assert(sync >= 0 && sync < packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id))
        assert(f.protocol.decode(schema, packets[sync].payload).achievements.some((r) => r.id === goal.id))
        const earnedPoints = achievementPoints(f.tables, f.state())
        assert(
            earnedPoints >= points + goal.achPoint,
            'the specific goal contributes its points alongside any other real catch goals',
        )
        const history = structuredClone(f.state().petCaptureResults)
        f.call('CatchPet', request)
        assert.deepEqual(f.state().petCaptureResults, history)
        assert.equal(achievementPoints(f.tables, f.state()), earnedPoints)
        f.call('AchievementReward', { u32: goal.id })
        f.call('AchievementReward', { u32: goal.id })
        const saved = structuredClone(achievementLedger(f.state()).entries[goal.id])
        const known = f.state(),
            duplicate = structuredClone(known),
            conflict = structuredClone(known),
            wrongSpecies = structuredClone(known),
            foreign = structuredClone(known),
            noHistory = structuredClone(known),
            tokens = [15084, 1000005, 500024, 1]
        duplicate.petCaptureResults['history:' + result.guid] = structuredClone(known.petCaptureResults[request.tar_id])
        assert.equal(captureCardProgressValue(f.tables, duplicate, tokens), 1)
        conflict.petCaptureResults['history:' + result.guid] = {
            ...structuredClone(known.petCaptureResults[request.tar_id]),
            item_id: 1000001,
        }
        assert.equal(
            captureCardProgressValue(f.tables, conflict, tokens),
            0,
            'ambiguous aliases do not count the same instance',
        )
        wrongSpecies.petCaptureResults[request.tar_id].pet_id = 500023
        assert.equal(
            captureCardProgressValue(f.tables, wrongSpecies, tokens),
            0,
            'the evolution family is not the captured species',
        )
        foreign.player.basic_info.id++
        assert.equal(captureCardProgressValue(f.tables, foreign, tokens), 0)
        delete noHistory.petCaptureResults
        assert.equal(
            captureCardProgressValue(f.tables, noHistory, tokens),
            0,
            'a current pet catch_item label alone is not history',
        )
        assert.deepEqual(f.state(), known)
        f.call('PetLock', { guid: result.guid, lock_operate: false })
        f.call('DelPet', { pet_list: [result.guid] })
        assert(!f.state().pets.some((p) => p.guid === result.guid))
        assert.equal(captureCardProgressValue(f.tables, f.state(), tokens), 1)
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(achievementLedger(f.state()).entries[goal.id], saved)
        assert.deepEqual(f.state().petCaptureResults, history)
    } finally {
        f.store.close()
    }
})
