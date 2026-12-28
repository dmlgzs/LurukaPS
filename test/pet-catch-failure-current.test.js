import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import policy from '../configs/pet-catch-policy.json' with { type: 'json' }
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { calculatePetCatchRate, currentPetCatchInputs } from '../src/pet-catch-rate.js'
import { catchRollPercent } from '../src/pet-catch-roll.js'
import { catchAttemptCount } from '../src/pet-catch-history.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { activeHeroFoodElements } from '../src/hero-food.js'
import { createHash } from 'node:crypto'

test('11914 quotes and 10714 draw percentages remain distinct on the two observed leaf camel hits', () => {
    const tables = new Tables(configuration().tables)
    const card = tables.get('pet_catchitem').find((row) => row.type === 1)
    const pet = tables.find('pet', 500035)
    // 20261212034611, 11914 lines 20/110, 10714 lines 46/148, 6517 line 142.
    // Full HP, capped power and survey 1 reconstruct the quote, not a claim
    // about the precise balance of this account.
    const input = {
        level: 9,
        hp: 1,
        maxHp: 1,
        modulus: pet.catchModulus,
        radian: pet.catchRadianModulus,
        power: 22,
        survey: 1,
        difficulty: 1,
        monsterType: 3,
    }
    const first = calculatePetCatchRate(tables, card, { ...input, used: 0 })
    const second = calculatePetCatchRate(tables, card, { ...input, used: 1 })
    assert.deepEqual([first, second], [9180, 9639])
    assert.deepEqual([catchRollPercent(first, 9763), catchRollPercent(second, 5357)], [97.63, 53.57])
})

test('current-client catch probability and real failure share scoped history, immutable receipts and atomic rollback', () => {
    const settings = { ...policy, strategy: 'current-client', currentModel: { ...policy.currentModel, approved: true } }
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catch-failure-current-')),
        file = path.join(dir, 'only.sqlite')
    let store = new Store(file),
        game = new Game(protocol, store, tables, { clock: () => 1800000000, catchPolicy: settings }),
        session = {},
        seq = 1
    const call = (name, body = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, body) })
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
    const objectId = 200940,
        id = ((3n << 56n) | BigInt(objectId)).toString(),
        cardId = 1000001
    const query = () => read('KiboCatchProbability', call('KiboCatchProbability', { cardId, objId: id })).probability
    const scan = (pet_len_id = 0) =>
        read('SyncCatchPetInfo', call('GetCatchPetInfo', { tar_id: [id], day_weather: 1, reason: 1, pet_len_id }))
            .pets[0]
    const reserve = (label) =>
        read('CatchPetCard', call('CatchPetCard', { is_create: true, item_id: cardId, client_param: label })).catch_key
    const catchRequest = (key) => ({ tar_id: id, item_id: cardId, catch_key: key, day_weather: 1 })
    const catchPet = (key) => read('CatchPet', call('CatchPet', catchRequest(key)))
    const count = () => catchAttemptCount({ state: state() }, id, 1)
    try {
        const token = 'food-query-only',
            food = {
                version: 1,
                clock: {
                    online: true,
                    paused: false,
                    at: 100,
                    session: createHash('sha256').update(token).digest('hex'),
                },
                active: { 1: 1 },
                issued: { 1: { status: 'active', group: 1, element: 123, remaining: 2 } },
            },
            foodState = { heroFood: food }
        assert.deepEqual([...activeHeroFoodElements({ state: foodState, now: 101, combatSessionId: token })], [123])
        assert.deepEqual([...activeHeroFoodElements({ state: foodState, now: 102, combatSessionId: token })], [])
        assert.equal(food.issued[1].remaining, 2, 'read-only probability does not advance a food clock')
        const card = tables.get('pet_catchitem').find((r) => r.type === 1),
            input = {
                level: 10,
                hp: 50,
                maxHp: 100,
                modulus: 10000,
                radian: 10000,
                power: 10,
                survey: 1,
                difficulty: 1,
                monsterType: 3,
                used: 0,
            }
        assert.equal(calculatePetCatchRate(tables, card, input), 550, '100/(2*20*50+1)+0.005 gives5.50%')
        assert.equal(
            calculatePetCatchRate(tables, card, { ...input, hp: 0 }),
            5000,
            'empty HP gives50% for these explicit coefficients',
        )
        assert.equal(
            calculatePetCatchRate(tables, card, { ...input, used: 1 }),
            577,
            'first soft multiplier is1.05 before display rounding',
        )
        assert.equal(calculatePetCatchRate(tables, { ...card, normalGuaranteeNum: '2' }, { ...input, used: 1 }), 10000)
        call('EnterGame', { open_id: 'catch-failure-current' })
        store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        call('GMCommand', modelCommand('give', [3, cardId, 4]))
        const row = tables.find('worldmap_100', objectId),
            p = row.position.split('|').map((v) => Math.round(Number(v) * 100)),
            manager = state().player.group_mgrs.find((r) => r.type === 1),
            control = manager.groups.find((g) => g.id === manager.cur_group).control
        const admit = () => {
            call('StateUpdate', {
                move_msg: {
                    map_id: 100,
                    move: [{ uuid: control, info: { pos: { x: p[0], y: p[1], z: p[2] }, angle: 0 } }],
                },
            })
            call('TryCreateWorldObj', { objs: [id] })
        }
        admit()
        assert(enemyDefinition(tables, state(), id))
        const bare = scan()
        assert.equal(bare.uuid, id)
        assert.equal(bare.grade ?? 0, 0)
        assert.equal(bare.rank ?? 0, 0)
        assert.deepEqual(bare.gene_infos, [])
        assert.deepEqual(bare.comprehension, [])
        assert.deepEqual(bare.catch_pet_times, [])
        assert.equal(state().petCatchPreviews?.[id], undefined)
        const base = query()
        assert(base > 0 && base < 10000, `actual target probability ${base}`)
        let randomCalls = 0
        game.rng = (max) => {
            assert.equal(max, 10000)
            randomCalls++
            return max - 1
        }
        const beforeQuery = snapshot()
        assert.equal(query(), base)
        assert.deepEqual(snapshot(), beforeQuery)
        assert.equal(randomCalls, 0)
        const key = reserve('1'),
            before = snapshot(),
            encode = protocol.encode
        protocol.encode = function (type, ...args) {
            if (type === protocol.byName.get('CSProtoCatchPet').rsp) throw Error('catch-failure-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => catchPet(key), /catch-failure-codec/)
        assert.deepEqual(snapshot(), before, 'failed encoding preserves the reserved card, attempts, SQL and pending')
        protocol.encode = encode
        const failed = catchPet(key)
        assert.equal(failed.success, false)
        assert.equal(failed.rand_rate, Math.fround(99.99))
        assert.equal(state().petCatchCards[key].result.probability, base)
        assert.equal(failed.guid, '0')
        assert.deepEqual(failed.rewards.rewards, [])
        assert.equal(state().pets.length, before.state.pets.length)
        assert.deepEqual(
            state().combat.entities[id],
            before.state.combat.entities[id],
            'failure does not change or retire the current actor',
        )
        assert.equal(state().petCaptureResults?.[id], undefined)
        assert.equal(count(), 1)
        assert.equal(state().petCatchCards[key].state, 'failed')
        const rolls = randomCalls,
            retried = catchPet(key)
        assert.equal(retried.success, false)
        assert.equal(retried.rand_rate, failed.rand_rate)
        assert.equal(randomCalls, rolls)
        assert.equal(count(), 1)
        assert.deepEqual(scan().catch_pet_times, [{ catch_color: 1, catch_times: 1, player_id: 0 }])
        assert.equal(state().petCatchPreviews?.[id], undefined)
        const lens = scan(7)
        assert.equal(lens.comprehension.length, 6)
        assert.deepEqual(scan().comprehension, [])
        assert.deepEqual(scan(7), lens)
        assert(query() >= base, 'new query includes current soft pity')
        call('CatchPetPlayOver', { tar_id: id, day_weather: 1 })
        const cancel = (catch_key) =>
            read('CatchPetCard', call('CatchPetCard', { is_create: false, item_id: cardId, catch_key }))
        assert.equal(cancel(key).item_id, 0, 'a settled failure cannot announce a card refund')
        assert.equal(state().petCatchCards[key].state, 'failed', 'settled failure cannot be cancelled into a refund')
        const cancelled = reserve('2')
        assert.equal(cancel(cancelled).item_id, cardId)
        const afterRefund = structuredClone(state().player.sbag_infos)
        assert.equal(cancel(cancelled).item_id, 0)
        assert.deepEqual(state().player.sbag_infos, afterRefund)
        assert.equal(count(), 1)
        call('GMCommand', modelCommand('give', [3, 9006401, 1]))
        call('UseItem', { itemid: 9006401, num: 1, args: ['0', '0'] })
        const c = {
            id: session.id,
            state: state(),
            tables,
            now: 1800000000,
            combatSessionId: session.token,
            rebornDoors: game.rebornDoors,
        }
        const inputs = currentPetCatchInputs(
            c,
            { id, enemy: enemyDefinition(tables, c.state, id), petId: c.state.petCatchPreviews[id].config_id },
            card,
            count(),
        )
        assert.equal(inputs.food, 5, 'current lucky food is a single configured addition')
        const foodSnapshot = snapshot()
        assert.equal(
            query(),
            calculatePetCatchRate(tables, card, inputs),
            'read-only query and settlement receive the same accepted food clock/session',
        )
        assert.deepEqual(snapshot(), foodSnapshot)
        const published = game.rebornDoors
            .snapshot(c.state)
            .active_door_scene?.find((r) => r.scene_id === c.state.world.map_id)
        assert.equal(
            game.rebornDoors.sceneWorldLevel(c.state),
            published?.world_level > 0 ? published.world_level : undefined,
        )
        const oldScope = state().petCatchPreviews[id].capture_scope
        game.rng = () => 0
        call('EnterWorldMap', { map_id: 200, point_id: 20001 })
        call('MapLoadFinish')
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        admit()
        assert.deepEqual(scan().catch_pet_times, [])
        scan(7)
        assert.notDeepEqual(
            state().petCatchPreviews[id].capture_scope,
            oldScope,
            'new admitted spawn refreshes its preview source',
        )
        assert.equal(count(), 0, 'old target pity is not silently attached to a new admitted instance')
        assert.equal(catchPet(key).success, false, 'old card receipt remains immutable after the runtime changes')
        const successKey = reserve('3')
        game.rng = () => 0
        const success = catchPet(successKey)
        assert.equal(success.success, true)
        assert.equal(success.rand_rate, 0)
        assert(state().pets.some((p) => p.guid === success.guid))
        assert.equal(count(), 1)
        assert.equal(catchPet(successKey).guid, success.guid)
        assert.equal(count(), 1)
        const savedCount = state().pets.length
        store.close()
        store = new Store(file)
        game = new Game(protocol, store, tables, {
            clock: () => 1800000000,
            catchPolicy: settings,
            rng: () => {
                throw Error('old receipt must not reroll')
            },
        })
        session = {}
        call('EnterGame', { open_id: 'catch-failure-current' })
        assert.equal(catchPet(key).success, false)
        assert.equal(catchPet(successKey).guid, success.guid)
        assert.equal(state().pets.length, savedCount)
    } finally {
        store.close()
        assert(
            path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep) &&
                path.basename(dir).startsWith('catch-failure-current-'),
        )
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
