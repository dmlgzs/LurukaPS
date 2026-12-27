import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { productionWorkGameFixture } from './production-work-game-fixture.js'
import { createPets } from '../src/pets.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { workAdd, workCompare } from '../src/production-work-fractions.js'
import { completed } from '../src/production.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'
import { ErrorCode } from '../src/error-codes.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { bagItems } from './helpers/valid-player-data.js'
import { committedPlayer } from './helpers/committed-player.js'
import foodPolicy from '../configs/manual-pet-food-policy.json' with { type: 'json' }

test('current manual pet food preserves fractional work credit, resumes only future work and commits bag/pet/sync together', () => {
    const parent = path.resolve(os.tmpdir()),
        directory = fs.mkdtempSync(path.join(parent, 'manual-pet-food-')),
        f = productionWorkGameFixture('manual-pet-food-current', { file: path.join(directory, 'test.sqlite') }),
        // One 30-point portion plus the starting 14 must still run out
        // before the 50 one-point units finish on the current recipe.
        foodId = 9005601,
        score = f.tables.find('food', foodId).satietyScore
    let guid
    const pet = () => f.state().pets.find((row) => row.guid === guid),
        record = () => f.state().home.productionWork.pets[guid],
        request = (num = 1, target = guid) => ({ itemid: foodId, num, args: ['1', target] }),
        decode = (packets, name) => {
            const e = f.protocol.byName.get(name),
                p = packets.find((row) => row.id === e.id)
            assert(p, name)
            return f.protocol.decode(e.rsp, p.payload)
        }
    try {
        f.edit((state) => {
            state.player.sbag_infos.items.push(...bagItems([{ itemid: foodId, itemnum: 10 }]))
            const build = state.home.builds.find((row) => row.guid === 1),
                station = f.tables.find('home_building_production', build.build_id),
                labor = String(station.laborType).split('|').map(Number),
                sizes = String(station.petSize).split('|').map(Number),
                definition = f.tables.get('pet_home_talent').find(
                    (row) =>
                        f.tables.find('mount', row.id) &&
                        sizes.includes(row.sizeType) &&
                        String(row.laborType)
                            .split('|')
                            .some((type) => labor.includes(Number(type))) &&
                        petModelEligibility(f.tables, row.id).eligible,
                )
            assert(definition, 'current mountable worker exists for the real station')
            const chosen = createPets(f.tables, state, definition.id, 1)[0]
            guid = chosen.guid
            Object.assign(chosen, { satiety_val: 14, talent_id: [] })
            chosen.labor_infos = chosen.labor_infos.map((row) =>
                labor.includes(row.labor_id) ? { ...row, labor_grade: 1 } : row,
            )
        })
        f.call('PetStationed', { pet_guid: guid, build_guid: 1, build_type: 1 })
        // Old saves could retain a wheel slot while working. Current 6560
        // withdraws the worker, so import only the legacy slot for this case.
        f.edit((state) => {
            const worker = state.pets.find((p) => p.guid === guid)
            assert.equal(worker.work_build, 1)
            worker.roulette_pos = 1
        })
        f.start(50)
        assert(f.job().seconds > 1)
        f.advance(1)
        assert.notEqual(record().balance.d, '1', 'real partial work created a fractional balance')
        const baseline = f.store.load(f.session.id),
            balance = structuredClone(record().balance),
            bag = f.bag(foodId),
            encode = f.protocol.encode.bind(f.protocol),
            schema = f.protocol.byName.get('CSProtoUseItem').rsp
        try {
            f.protocol.encode = (name, value) => {
                if (name === schema) throw Error('manual-food ACK codec')
                return encode(name, value)
            }
            assert.throws(() => f.call('UseItem', request()), /manual-food ACK codec/)
            assert.deepEqual(f.store.load(f.session.id), baseline)
        } finally {
            f.protocol.encode = encode
        }
        const packet = f.frame('UseItem', request()),
            cache = new ReplayWindow()
        let sent
        const send = () => {
            const hit = cache.find(packet)
            if (hit) return hit
            sent = f.dispatch(packet)
            const buffers = sent.map((p) => encodeFrame(p, p.payload))
            cache.save(packet, buffers)
            return buffers
        }
        const first = send()
        assert.equal(workCompare(record().balance, workAdd(balance, score)), 0)
        assert.equal(f.bag(foodId), bag - 1)
        assert.deepEqual(decode(sent, 'CSProtoUseItem').rewards, [])
        const syncId = f.protocol.byName.get('CSProtoPetInfoSync').id,
            bagId = f.protocol.byName.get('CSProtoSyncPlayerData').id
        assert(sent.findIndex((p) => p.id === syncId) < sent.findIndex((p) => p.id === packet.id))
        assert(sent.findIndex((p) => p.id === bagId) < sent.findIndex((p) => p.id === packet.id))
        assert.equal(
            decode(sent, 'CSProtoPetInfoSync').pet_infos.pets.find((p) => p.guid === guid).satiety_val,
            pet().satiety_val,
        )
        assert(
            !sent.some((p) => p.id === f.protocol.byName.get('CSProtoWorldBuffSync').id),
            'approved satiety-only branch emits no guessed buff',
        )
        const after = f.store.load(f.session.id)
        assert.deepEqual(send(), first)
        assert.deepEqual(f.store.load(f.session.id), after)
        // Hero food was implemented after this pet-only regression was added.
        // Keep the separation check against the current public contract rather
        // than reintroducing the old unavailable-hero behavior to pass a test.
        const petBalanceBeforeHeroFood = structuredClone(record().balance),
            heroFoodStock = f.bag(foodId),
            heroPackets = f.call('UseItem', { itemid: foodId, num: 1, args: ['0', '0'] }),
            heroFood = Object.values(f.state().heroFood.issued).find(
                (r) => r.itemId === foodId && r.status === 'active',
            )
        assert(heroFood)
        assert.equal(heroFood.buffId, f.tables.find('food', foodId).buffId)
        assert.equal(f.bag(foodId), heroFoodStock - 1)
        assert.deepEqual(record().balance, petBalanceBeforeHeroFood, 'hero food does not credit the pet balance')
        assert(heroPackets.some((p) => p.id === f.protocol.byName.get('CSProtoWorldBuffSync').id))
        const rejected = f.store.load(f.session.id)
        assert.throws(
            () => f.call('UseItem', request(1, f.workerGuid)),
            (e) => e.code === ErrorCode.UseItemArgFail,
        )
        assert.deepEqual(f.store.load(f.session.id), rejected)
        f.advance(10000)
        assert.equal(pet().work_pause, true)
        const done = completed(f.job(), f.now())
        assert(done < 50)
        assert.equal(done, 14 + score)
        f.call('UseItem', request())
        assert.equal(pet().work_pause, false)
        assert.equal(completed(f.job(), f.now()), done, 'feeding cannot backfill the paused interval')
        f.advance(10000)
        f.call('ProductFinish', { guid: 1, is_all: true })
        f.edit((state) => {
            const p = state.pets.find((row) => row.guid === guid),
                r = state.home.productionWork.pets[guid]
            p.satiety_val = 97
            r.lastWire = 97
            r.balance = { n: '195', d: '2' }
        })
        const beforeCap = f.store.load(f.session.id)
        assert.throws(
            () => f.call('UseItem', request(2)),
            (e) => e.code === ErrorCode.UseItemArgFail,
        )
        assert.deepEqual(f.store.load(f.session.id), beforeCap)
        f.call('UseItem', request())
        assert.equal(pet().satiety_val, 100)
        assert.equal(workCompare(record().balance, 100), 0)
        assert.equal(
            workCompare(
                f.state().home.productionWork.stats.manualRecovery,
                workAdd(beforeCap.state.home.productionWork.stats.manualRecovery, { n: '5', d: '2' }),
            ),
            0,
        )
        assert.equal(
            workCompare(
                f.state().home.productionWork.stats.manualWaste,
                workAdd(beforeCap.state.home.productionWork.stats.manualWaste, { n: String(score * 2 - 5), d: '2' }),
            ),
            0,
        )
        const full = f.store.load(f.session.id)
        assert.throws(
            () => f.call('UseItem', request()),
            (e) => e.code === ErrorCode.PetSatietyIsFull,
        )
        assert.deepEqual(f.store.load(f.session.id), full)
        f.store.flushPending()
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert.equal(workCompare(saved.home.productionWork.pets[guid].balance, 100), 0)
        f.restart()
        assert.equal(pet().satiety_val, 100)
        assert.equal(workCompare(record().balance, 100), 0)
    } finally {
        f.close()
        const resolved = path.resolve(directory)
        assert.equal(path.dirname(resolved), parent)
        assert(path.basename(resolved).startsWith('manual-pet-food-'))
        fs.rmSync(resolved, { recursive: true, force: true })
    }
})

test('current ordinary wheel pet accepts one oversized meal with empty Rewards and preserves rejected food requests', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1,
        guid,
        other
    const call = (name, request = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state
    try {
        call('EnterGame', { open_id: 'manual-pet-food-ordinary-current' })
        const food = tables.find('food', 9002901),
            mount = tables
                .get('mount')
                .find(
                    (row) =>
                        tables.find('pet_home_talent', row.id)?.satietyScore === 100 &&
                        petModelEligibility(tables, row.id).eligible,
                )
        assert(food?.satietyScore > 1 && mount, 'current meal exceeds the one-point deficit of an eligible mount')
        store.transact(session.id, 0, (saved) => {
            const pets = createPets(tables, saved, mount.id, 2)
            guid = pets[0].guid
            other = pets[1].guid
            pets[0].satiety_val = 99
            grantRewards(tables, saved, [
                { itemtype: 3, itemid: food.id, itemnum: 2 },
                { itemtype: 25, itemid: mount.unlock, itemnum: 1 },
            ])
        })
        call('PetSetRoulettePos', { guid, pos: 1 })
        const request = { itemid: food.id, num: 1, args: ['1', guid] },
            before = store.load(session.id)
        const enabled = foodPolicy.enabled
        try {
            foodPolicy.enabled = false
            assert.throws(
                () => call('UseItem', request),
                (e) => e.code === ErrorCode.FunctionClosed,
            )
            foodPolicy.enabled = 'false'
            assert.throws(
                () => call('UseItem', request),
                (e) => e.code === ErrorCode.GameConfig,
            )
        } finally {
            foodPolicy.enabled = enabled
        }
        assert.deepEqual(store.load(session.id), before)
        assert.throws(
            () => call('UseItem', { ...request, args: ['1', other] }),
            (e) => e.code === ErrorCode.UseItemArgFail,
        )
        assert.throws(
            () => call('UseItem', { ...request, args: [] }),
            (e) => e.code === ErrorCode.UseItemArgFail,
        )
        assert.throws(
            () => call('UseItem', { ...request, num: 2 }),
            (e) => e.code === ErrorCode.UseItemArgFail,
        )
        assert.deepEqual(store.load(session.id), before)
        const packets = call('UseItem', request),
            ack = packets.find((p) => p.id === protocol.byName.get('CSProtoUseItem').id)
        assert.deepEqual(protocol.decode(protocol.byName.get('CSProtoUseItem').rsp, ack.payload).rewards, [])
        const profiles = packets.filter((p) => p.id === 6517)
        assert.equal(profiles.length, 1)
        const changed = protocol.decode(protocol.byId.get(6517).rsp, profiles[0].payload)
        assert.deepEqual(
            changed.pet_infos.pets.map((p) => [p.guid, p.satiety_val]),
            [[guid, 100]],
        )
        assert(!packets.some((p) => [6547, 10006].includes(p.id)))
        assert(packets.findIndex((p) => p.id === 5008) >= 0 && packets.indexOf(profiles[0]) < packets.indexOf(ack))
        assert.equal(state().pets.find((p) => p.guid === guid).satiety_val, 100)
        assert.equal(state().player.sbag_infos.items.find((row) => row.itemid === food.id).itemnum, 1)
        assert.equal(state().home.productionWork, undefined, 'feeding an idle pet does not invent a work ledger')
        assert(!packets.some((p) => p.id === protocol.byName.get('CSProtoWorldBuffSync').id))
    } finally {
        store.close()
    }
})
