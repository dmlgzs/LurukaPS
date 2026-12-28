import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { compileCurrentFinishCondition } from '../src/finish-condition-service.js'
import { parseRewards } from '../src/rewards.js'

test('current specified family and species capture completes from the actual successful source and survives release and cold login', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-specific-current-')),
        file = path.join(dir, 'private.sqlite'),
        name = 'capture-specific-current',
        targetId = 200940,
        target = ((3n << 56n) | BigInt(targetId)).toString(),
        achievement = 4020024,
        state = () => f.state(),
        value = () => state().achievements.entries[achievement]?.value ?? 0,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        sequences = () => f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        response = (packets, name) => decode(packets.find((p) => p.id === f.protocol.byName.get('CSProto' + name).id))
    let f = petModelFixture(name, file)
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, 1000001, 3]))
        f.call('GMCommand', modelCommand('give', [5, 500220, 1]))
        assert.equal(value(), 0, 'an owned gift/GM pet is not evidence of a successful capture')
        const source = f.tables.find('worldmap_100', targetId),
            manager = state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control,
            [x, y, z] = source.position.split('|').map((v) => Math.round(Number(v) * 100))
        assert.equal(source.expandId, 3230)
        f.call('StateUpdate', {
            move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
        })
        f.call('TryCreateWorldObj', { objs: [target] })
        f.call('GetCatchPetInfo', { tar_id: [target], day_weather: 0 })
        assert.equal(state().petCatchPreviews[target].config_id, 500220)
        const reserve = response(
                f.call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '1' }),
                'CatchPetCard',
            ),
            request = { tar_id: target, item_id: 1000001, catch_key: reserve.catch_key },
            before = state(),
            beforeSql = sql(),
            beforeSequences = sequences(),
            original = f.protocol.encode,
            syncType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, data) {
                if (type === syncType && data.achievements.some((r) => r.id === achievement && r.count[0] === 1))
                    throw Error('capture-specific-codec')
                return original.call(this, type, data)
            }
            assert.throws(() => f.call('CatchPet', request), /capture-specific-codec/)
        } finally {
            f.protocol.encode = original
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), beforeSql)
        assert.deepEqual(sequences(), beforeSequences)
        const packets = f.call('CatchPet', request),
            result = response(packets, 'CatchPet'),
            pet = state().pets.find((r) => r.guid === result.guid),
            notice = packets.find((p) => p.id === 9900 && decode(p).achievements.some((r) => r.id === achievement)),
            item = decode(notice).achievements.find((r) => r.id === achievement),
            fact = state().captureTalentProgress.captures[pet.guid]
        assert.equal(pet.config_id, 500220)
        assert.equal(fact.pet_id, 500220)
        assert.equal(fact.family_id, 199)
        assert.deepEqual(item.count, [1])
        assert(BigInt(item.finish_time) > 0n)
        assert(packets.indexOf(notice) < packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id))
        const model = achievementCatalogue(f.tables)
        assert([3020013, 4020024, 4020025].every((id) => model.rules.get(id).supported))
        assert(
            !compileCurrentFinishCondition(f.tables, '12014#94#500220#1', { scope: 'achievement', target: 1 })
                .supported,
        )
        const history = structuredClone(state().captureTalentProgress),
            count = state().pets.length
        f.call('CatchPet', request)
        assert.deepEqual(state().captureTalentProgress, history)
        assert.equal(state().pets.length, count)
        assert.deepEqual(
            response(f.call('AchievementReward', { u32: achievement }), 'AchievementReward').rewards,
            parseRewards(model.byId.get(achievement).reward),
        )
        assert(state().achievements.entries[achievement].claimed)
        assert.deepEqual(response(f.call('AchievementReward', { u32: achievement }), 'AchievementReward').rewards, [])
        f.call('PetLock', { guid: pet.guid, lock_operate: false })
        f.call('DelPet', { pet_list: [pet.guid] })
        assert(!state().pets.some((r) => r.guid === pet.guid))
        assert.deepEqual(state().captureTalentProgress, history)
        f.store.close()
        f = petModelFixture(name, file)
        assert.equal(value(), 1)
        assert(state().achievements.entries[achievement].claimed)
        assert.deepEqual(state().captureTalentProgress, history)
        f.call('CatchPet', request)
        assert(!state().pets.some((r) => r.guid === pet.guid))
        assert.deepEqual(state().captureTalentProgress, history)
    } finally {
        f.store.close()
    }
})
