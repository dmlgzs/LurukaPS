import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { captureTalentProgressValue } from '../src/capture-talent-progress.js'
import { hatchStarPalettes, hatchVariantPool } from '../src/hatch-effects.js'
import { achievementCatalogue } from '../src/achievements.js'

test('real successful mixed captures count their basic and combined classes once from immutable appearance facts', () => {
    const f = petModelFixture('capture-mixed-current'),
        state = () => f.state(),
        encode = f.protocol.encode,
        value = (kind) => captureTalentProgressValue(f.tables, state(), [10243, kind, 0, 0, 50]),
        values = () => [1, 2, 3, 4, 5].map(value),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        response = (frames, name) =>
            decode(frames.find((packet) => packet.id === f.protocol.byName.get('CSProto' + name).id))
    try {
        const model = achievementCatalogue(f.tables),
            rows = f.tables.get('achievement').filter((row) => row.finishCondition.startsWith('10243#'))
        assert.equal(rows.length, 10)
        assert(rows.every((row) => model.rules.get(row.id).supported))
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, 1000001, 3]))
        assert.deepEqual(values(), [0, 0, 0, 0, 0])
        const prepare = (objectId, special) => {
            const target = ((3n << 56n) | BigInt(objectId)).toString(),
                row = f.tables.find('worldmap_100', objectId),
                group = state().player.group_mgrs.find((entry) => entry.type === 1),
                hero = group.groups.find((entry) => entry.id === group.cur_group).control,
                [x, y, z] = row.position.split('|').map((n) => Math.round(Number(n) * 100))
            f.call('StateUpdate', {
                move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
            })
            f.call('TryCreateWorldObj', { objs: [target] })
            f.call('GetCatchPetInfo', { tar_id: [target], day_weather: 0 })
            const petId = state().petCatchPreviews[target].profile.config_id,
                color = special === 3 ? hatchVariantPool(f.tables, petId)[0].id : 0,
                colorful = special === 5 ? hatchStarPalettes(f.tables, petId)[0].id : 0
            f.store.transact(f.session.id, 0, (s) => {
                // Sealed specimen appearance checkpoint; the test exercises
                // real capture, not wild presentation or appearance probability.
                Object.assign(s.petCatchPreviews[target].profile, { special, color, colorful })
            })
            const preview = response(
                f.call('GetCatchPetInfo', { tar_id: [target], day_weather: 0 }),
                'SyncCatchPetInfo',
            ).pets[0]
            assert.equal(preview.uuid, target)
            assert.equal(state().petCatchPreviews[target].profile.special, special)
            const card = response(
                f.call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: String(objectId) }),
                'CatchPetCard',
            )
            return { tar_id: target, item_id: 1000001, catch_key: card.catch_key, day_weather: 0 }
        }
        const first = prepare(4500014, 3),
            before = state(),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            seq = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        assert.deepEqual(values(), [0, 0, 0, 0, 0], 'preview and reserved card are not successful captures')
        let intercepted = false
        f.protocol.encode = function (type, message, ...args) {
            if (type === schema && message.achievements.some((row) => row.id === 4020022 && row.count[0] === 1)) {
                intercepted = true
                throw Error('capture-mixed-codec')
            }
            return encode.call(this, type, message, ...args)
        }
        assert.throws(() => f.call('CatchPet', first), /capture-mixed-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), seq)
        const frames = f.call('CatchPet', first),
            petGuid = response(frames, 'CatchPet').guid
        assert.equal(
            decode(frames.find((packet) => packet.id === 6517)).pet_infos.pets.find((pet) => pet.guid === petGuid)
                .special,
            3,
        )
        assert.deepEqual(values(), [1, 1, 1, 0, 0])
        assert(frames.some((packet) => packet.id === 9900))
        assert.deepEqual(
            JSON.parse(sql().state).captureTalentProgress.captures[petGuid].appearance,
            state().captureTalentProgress.captures[petGuid].appearance,
        )
        f.call('CatchPet', first)
        assert.deepEqual(values(), [1, 1, 1, 0, 0])
        f.store.transact(f.session.id, 0, (s) => {
            const pet = s.pets.find((row) => row.guid === petGuid)
            Object.assign(pet, { special: 5, color: 0, colorful: hatchStarPalettes(f.tables, pet.config_id)[0].id })
        })
        f.call('PetLock', { guid: petGuid, lock_operate: false })
        assert.deepEqual(values(), [1, 1, 1, 0, 0], 'later asset appearance cannot rewrite capture history')
        f.call('DelPet', { pet_list: [petGuid] })
        assert.deepEqual(values(), [1, 1, 1, 0, 0], 'release preserves the actual captured appearance')
        const second = prepare(201083, 5),
            secondFrames = f.call('CatchPet', second)
        assert.equal(response(secondFrames, 'CatchPet').success, true)
        assert.deepEqual(values(), [1, 2, 1, 1, 1])
        const legacy = structuredClone(state())
        delete legacy.captureTalentProgress.captures[petGuid].appearance
        assert.equal(
            captureTalentProgressValue(f.tables, legacy, [10243, 1, 0, 0, 1]),
            0,
            'missing old appearance is never inferred',
        )
        assert.equal(
            captureTalentProgressValue(f.tables, legacy, [15040, 4, 1]),
            Object.values(legacy.captureTalentProgress.captures).filter((row) => row.talent_id === 4).length,
            'legacy missing appearance preserves exact-tier facts',
        )
        f.call('CatchPet', second)
        assert.deepEqual(values(), [1, 2, 1, 1, 1])
        assert.equal(state().achievements.entries[4020021].value, 2)
        for (const id of [4020022, 4020023]) {
            f.call('AchievementReward', { u32: id })
            assert(state().achievements.entries[id].claimed)
        }
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(values(), [1, 2, 1, 1, 1])
        assert(state().achievements.entries[4020022].claimed && state().achievements.entries[4020023].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
