import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import {
    captureTalentSnapshot,
    captureTalentFacts,
    captureTalentExactCount,
    captureTalentProgressRule,
} from '../src/capture-talent-progress.js'
import { journeyModel } from '../src/journey.js'
import { Store } from '../src/store.js'
import { storedPlayer } from './stored-player-fixture.js'
import { Game } from '../src/game.js'
import { petData, petGrade } from '../src/pets.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { achievementCatalogue } from '../src/achievements.js'

test('current fixed customized catch seals its actual talent4 fact once with full packet rollback and cold persistence', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-talent-current-')),
        file = path.join(dir, 'runtime.sqlite'),
        f = petModelFixture('capture-talent-current', file),
        objectId = 4500137,
        uuid = ((3n << 56n) | BigInt(objectId)).toString(),
        cardId = 1000001,
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let closed = false,
        coldStore
    try {
        // Keep the admitted catch deterministic across injected codec failures.
        f.game.rng = (min, max) => (max === undefined ? 0 : min)
        const goals = [4060301, 4060302, 4060303],
            model = journeyModel(f.tables)
        assert(goals.every((id) => model.byTarget.get(id).supported))
        assert([4020010, 4020011, 4020012].every((id) => achievementCatalogue(f.tables).rules.get(id).supported))
        assert(!captureTalentProgressRule(f.tables, [15040, 0, 1]))
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, cardId, 2]))
        assert.equal(captureTalentFacts(f.state()).revision, 0, 'inventory grants are not captured quality facts')
        const row = f.tables.find('worldmap_100', objectId),
            group = f.state().player.group_mgrs.find((r) => r.type === 1),
            hero = group.groups.find((r) => r.id === group.cur_group).control,
            xyz = row.position.split('|').map((v) => Math.round(Number(v) * 100))
        assert.equal(row.expandId, 713)
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [uuid] })
        const previewPackets = f.call('GetCatchPetInfo', { tar_id: [uuid], day_weather: 1, reason: 1, pet_len_id: 7 }),
            preview = decode(previewPackets.find((p) => p.id === f.protocol.byName.get('CSProtoSyncCatchPetInfo').id))
                .pets[0],
            expected = captureTalentSnapshot(f.tables, { config_id: 500134, comprehension: preview.comprehension })
        // This existing world actor is fixed custom5001341, not a rerolled or
        // edited profile: recommended3/5 levels6 each yield3; other levels5=0.
        assert.equal(expected.total_iv, 6)
        assert.equal(expected.talent_id, 4)
        assert.equal(captureTalentFacts(f.state()).revision, 0, 'preview is not a successful capture')
        const reservation = f.call('CatchPetCard', {
                is_create: true,
                item_id: cardId,
                client_param: '70001',
            }),
            key = decode(reservation.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPetCard').id)).catch_key,
            request = { tar_id: uuid, item_id: cardId, catch_key: key, day_weather: 1 },
            before = f.state(),
            saved = sql(),
            encode = f.protocol.encode,
            sequences = f.store.db.prepare('SELECT name,value FROM sequences ORDER BY name').all()
        f.protocol.encode = function (type, data) {
            if (type === f.protocol.byName.get('CSProtoPetInfoSync').rsp) throw Error('capture-talent-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => f.call('CatchPet', request), /capture-talent-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), saved)
        assert.deepEqual(f.store.db.prepare('SELECT name,value FROM sequences ORDER BY name').all(), sequences)
        f.protocol.encode = function (type, data) {
            if (type === f.protocol.byId.get(11880).rsp) throw Error('capture-talent-journey-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => f.call('CatchPet', request), /capture-talent-journey-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), saved)
        assert.deepEqual(f.store.db.prepare('SELECT name,value FROM sequences ORDER BY name').all(), sequences)
        const packets = f.call('CatchPet', request),
            result = decode(packets.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id)),
            pet = f.state().pets.find((r) => r.guid === result.guid),
            book = structuredClone(captureTalentFacts(f.state())),
            fact = book.captures[result.guid]
        assert.equal(result.success, true)
        assert.equal(pet.customized_id, 5001341)
        assert.equal(book.revision, 1)
        assert.equal(fact.pet_id, 500134)
        assert.equal(fact.target_id, uuid)
        assert.equal(fact.map_id, 100)
        assert.equal(fact.talent_id, 4)
        assert.equal(fact.total_iv, 6)
        assert.deepEqual(fact.comprehension, preview.comprehension)
        assert.deepEqual(fact.formula, expected.formula)
        assert.equal(captureTalentExactCount(f.state(), 4), 1)
        assert.equal(captureTalentExactCount(f.state(), 5), 0)
        const progress = packets.find((p) => p.id === 11880)
        assert(
            progress &&
                packets.indexOf(progress) <
                    packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id),
        )
        const synced = decode(progress)
        assert.equal(synced.journey_target.find((r) => r.target_id === 4060301).target_progress[0].condition_val, 1)
        assert.equal(f.state().journey.targets[4060301].complete, true)
        assert.equal(f.state().journey.targets[4060302].value, 0)
        assert.equal(f.state().journey.targets[4060303].value, 0)
        f.call('CatchPet', request)
        assert.deepEqual(captureTalentFacts(f.state()), book, 'same successful card is not another captured quality')
        const afterTraining = structuredClone(f.state())
        afterTraining.pets
            .find((r) => r.guid === pet.guid)
            .comprehension.forEach((r) => {
                r.level = 9
            })
        assert.equal(
            captureTalentExactCount(afterTraining, 4),
            1,
            'later owned levels are not the historical captured classification',
        )
        afterTraining.pets = []
        assert.equal(
            captureTalentExactCount(afterTraining, 4),
            1,
            'query does not require a still-owned pet; not a release-protocol test',
        )
        // A second source is required for the highest-tier achievement9900 and
        // the selected high-tier-does-not-credit-low-tier rule. This normal
        // actor's profile is an explicit already-published server checkpoint,
        // constructed once by the current generator, not a live crypto sample.
        const normalId = 201083,
            normalUuid = ((3n << 56n) | BigInt(normalId)).toString(),
            normalRow = f.tables.find('worldmap_100', normalId),
            normalPos = normalRow.position.split('|').map((n) => Math.round(Number(n) * 100)),
            normalEnemy = enemyDefinition(f.tables, f.state(), normalUuid)
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero, info: { pos: { x: normalPos[0], y: normalPos[1], z: normalPos[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [normalUuid] })
        assert.equal(normalEnemy.config_id, 320020)
        const normalProfile = petData(f.tables, 500820, '0', 0, 1001, (max) => max - 1),
            normalExpected = captureTalentSnapshot(f.tables, normalProfile)
        assert.equal(normalExpected.total_iv, 16)
        assert.equal(normalExpected.talent_id, 6)
        const previewRequest = {
            tar_id: [normalUuid],
            day_weather: 1,
            reason: 1,
            pet_len_id: 7,
        }
        f.call('GetCatchPetInfo', previewRequest)
        f.store.transact(f.session.id, 0, (s) => {
            const sample = s.petCatchPreviews[normalUuid]
            assert.equal(sample.config_id, 500820)
            assert.equal(sample.enemy_id, normalEnemy.config_id)
            assert.equal(sample.customized_id, 0)
            // Keep the actual spawn scope and gene source. Only this case's
            // six aptitude values are selected for the tier-six assertion.
            sample.comprehension = sample.profile.comprehension = normalProfile.comprehension
            sample.grade = sample.profile.grade = petGrade(f.tables, sample.profile)
        })
        const normalPreview = f.call('GetCatchPetInfo', previewRequest)
        assert.deepEqual(
            decode(normalPreview.find((p) => p.id === f.protocol.byName.get('CSProtoSyncCatchPetInfo').id)).pets[0]
                .comprehension,
            normalProfile.comprehension,
        )
        assert.equal(captureTalentFacts(f.state()).revision, 1)
        const nextCard = f.call('CatchPetCard', { is_create: true, item_id: cardId, client_param: '70002' }),
            nextKey = decode(nextCard.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPetCard').id)).catch_key,
            highRequest = { tar_id: normalUuid, item_id: cardId, catch_key: nextKey, day_weather: 1 },
            highBefore = f.state(),
            highSql = sql(),
            highSequences = f.store.db.prepare('SELECT name,value FROM sequences ORDER BY name').all()
        f.protocol.encode = function (type, data) {
            if (type === f.protocol.byId.get(9900).rsp && data.achievements?.some((row) => row.id === 4020010))
                throw Error('capture-talent-achievement-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => f.call('CatchPet', highRequest), /capture-talent-achievement-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), highBefore)
        assert.deepEqual(sql(), highSql)
        assert.deepEqual(f.store.db.prepare('SELECT name,value FROM sequences ORDER BY name').all(), highSequences)
        const highPackets = f.call('CatchPet', highRequest),
            highResult = decode(highPackets.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id)),
            finalBook = structuredClone(captureTalentFacts(f.state())),
            achievements = highPackets.filter((p) => p.id === 9900).flatMap((p) => decode(p).achievements)
        assert.equal(highResult.success, true)
        assert.equal(finalBook.revision, 2)
        assert.equal(finalBook.captures[highResult.guid].talent_id, 6)
        assert.equal(captureTalentExactCount(f.state(), 4), 1, 'higher tier6 does not increment tier4')
        assert.equal(captureTalentExactCount(f.state(), 5), 0, 'higher tier6 does not credit tier5')
        assert.equal(captureTalentExactCount(f.state(), 6), 1)
        assert.equal(f.state().journey.targets[4060303].complete, true)
        assert.equal(f.state().journey.targets[4060302].value, 0)
        assert.deepEqual(
            achievements.filter((r) => r.id === 4020010).map((r) => r.count),
            [[1]],
        )
        assert(f.state().achievements.entries[4020010].finishTime > 0)
        assert.equal(f.state().achievements.entries[4020011].value, 1)
        assert.equal(f.state().achievements.entries[4020012].value, 1)
        f.call('CatchPet', highRequest)
        assert.deepEqual(captureTalentFacts(f.state()), finalBook)
        f.store.close()
        closed = true
        coldStore = new Store(file)
        const game = new Game(f.protocol, coldStore, f.tables, { clock: () => 1800000000 }),
            session = {},
            enter = f.protocol.byName.get('CSProtoEnterGame')
        game.dispatch(session, { id: enter.id, seq: 1, payload: f.protocol.encode(enter.req, { open_id: f.name }) })
        assert.deepEqual(captureTalentFacts(coldStore.load(session.id).state), finalBook)
        assert.equal(coldStore.load(session.id).state.journey.targets[4060301].complete, true)
        assert.deepEqual(storedPlayer(coldStore, session.id).captureTalentProgress, finalBook)
    } finally {
        if (!closed) f.store.close()
        coldStore?.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
