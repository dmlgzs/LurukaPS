import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { productionWorkGameFixture } from './production-work-game-fixture.js'
import { createPets } from '../src/pets.js'
import { indexRoster } from '../src/roster-index.js'
import { editPet, managePets, petByGuid } from '../src/roster-draft.js'
import { grantRewards } from '../src/rewards.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { currentPetSatietyBalance } from '../src/production-work.js'
import { workFraction as F, workCompare as cmp } from '../src/production-work-fractions.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'
import { savedRow } from './helpers/committed-player.js'
import policy from '../configs/production-work-policy.json' with { type: 'json' }

test('mounted lookup reads the edited balance, validates gapped ordinals and skips unrelated pets', () => {
    let reads = 0
    const pets = Object.freeze(
        Array.from({ length: 313 }, (_, i) =>
            Object.freeze({
                get guid() {
                    reads++
                    return String(i + 1)
                },
                satiety_val: 31,
            }),
        ),
    )
    const rows = new Map(pets.map((value, i) => [value.guid, { value, ordinal: i === 311 ? 313 : i }]))
    indexRoster({ value: pets, rows })
    const state = { pets }
    managePets(state, structuredClone)
    reads = 0
    assert.equal(petByGuid(state, '313').satiety_val, 31)
    editPet(state, '313').satiety_val = 30
    assert.equal(petByGuid(state, '313').satiety_val, 30)
    assert.equal(pets[312].satiety_val, 31)
    assert(reads < 10)
    assert.equal(petByGuid(state, '312'), pets[311])
    assert.equal(petByGuid(state, '314'), undefined)
})

test('9120 mounted satiety applies learned 5015 before threshold feeding, preserving the exact remainder', () => {
    const f = productionWorkGameFixture('mount-saving-technology', { productionWorkPolicy: policy })
    try {
        const guid = f.edit((s) => {
            s.player.basic_info.lv = 45
            s.home.technology.levels[30091] = { level: 1, lastTime: 0 }
            const [pet] = createPets(f.tables, s, 500022, 1)
            grantRewards(f.tables, s, [
                { itemtype: 25, itemid: f.tables.find('mount', pet.config_id).unlock, itemnum: 1 },
            ])
            pet.satiety_val = 31
            pet.talent_id = []
            return pet.guid
        })
        const balance = () => {
            const state = f.state()
            return currentPetSatietyBalance(
                state,
                state.pets.find((row) => row.guid === guid),
            )
        }
        const act = (action) => f.call('WorldMapPlayerPlayerAction', { action })
        f.call('PetSetRoulettePos', { guid, pos: 1 })
        f.call('OperateSnackBag', { source_bag: 1, source_slot: 0, operate_type: 1, item_id: 9002901, item_num: 1 })
        f.call('SetSnackBagNum', { info: [{ bag_type: 1, num: 30 }] })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('WorldMapPlayerStatus', { status: 1, arg: guid })
        act(2)
        assert.equal(cmp(balance(), F(3075, 100)), 0, 'speed technology alone does not reduce satiety cost')
        f.call('HomeTechnologyLevelUp', { type: 3, subType: 30058 })
        act(1)
        assert.equal(cmp(balance(), F(3075, 100)), 0, 'the zero-cost jump remains free')
        act(2)
        assert.equal(cmp(balance(), F(30525, 1000)), 0, 'dash costs 0.25 times 90 percent')
        for (let i = 0; i < 3; i++) assert.ok(!act(3).some((p) => p.id === 6570))
        assert.equal(cmp(balance(), F(3012, 100)), 0)
        const fed = act(3)
        assert.equal(fed.filter((p) => p.id === 6570).length, 1)
        assert(
            !fed.some((p) => p.id === 10006),
            'auto-feeding within the same action never exposes a transient speed band',
        )
        assert.equal(f.state().snackBags[1].items[0].item_num, 0)
        const gain = f.tables.find('food', 9002901).satietyScore
        assert.equal(cmp(balance(), F(29985 + gain * 1000, 1000)), 0)
    } finally {
        f.close()
    }
})

test('current mount action preserves fractions, consumes slot-order snacks atomically and hands the exact balance to production', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-mount-snack-')), 'private.sqlite'),
        f = productionWorkGameFixture('mount-satiety-current', { file, productionWorkPolicy: policy }),
        foodId = 9002901,
        score = f.tables.find('food', foodId).satietyScore,
        encode = f.protocol.encode,
        sql = () => savedRow(f.store, f.session.id),
        decode = (packets, id) =>
            f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    let guid, micro, steps
    const pet = () => f.state().pets.find((p) => p.guid === guid),
        balance = () => currentPetSatietyBalance(f.state(), pet()),
        bag = () => f.state().snackBags[1],
        add = (slot, count) =>
            f.call('OperateSnackBag', {
                source_bag: 1,
                source_slot: slot,
                operate_type: 1,
                item_id: foodId,
                item_num: count,
            }),
        action = () => f.call('WorldMapPlayerPlayerAction', { action: 2 })
    try {
        f.edit((s) => {
            const build = s.home.builds.find((r) => r.guid === 1),
                station = f.tables.find('home_building_production', build.build_id),
                labor = String(station.laborType).split('|').map(Number),
                sizes = String(station.petSize).split('|').map(Number),
                definition = f.tables.get('pet_home_talent').find((row) => {
                    const mount = f.tables.find('mount', row.id)
                    return (
                        mount &&
                        mount.jumpCost === 0 &&
                        mount.dashCost > 0 &&
                        mount.dashCost < 1 &&
                        sizes.includes(row.sizeType) &&
                        String(row.laborType)
                            .split('|')
                            .some((id) => labor.includes(Number(id))) &&
                        petModelEligibility(f.tables, row.id).eligible
                    )
                })
            assert(definition, 'current data provides a real mountable worker')
            const p = createPets(f.tables, s, definition.id, 1)[0]
            grantRewards(f.tables, s, [
                { itemtype: 25, itemid: f.tables.find('mount', p.config_id).unlock, itemnum: 1 },
            ])
            guid = p.guid
            Object.assign(p, { satiety_val: 32, talent_id: [] })
            p.labor_infos = p.labor_infos.map((r) => (labor.includes(r.labor_id) ? { ...r, labor_grade: 1 } : r))
            micro = Math.round(f.tables.find('mount', p.config_id).dashCost * 1000000)
            steps = Math.floor(1000000 / micro) + 1
        })
        f.call('PetSetRoulettePos', { guid, pos: 1 })
        add(0, 2)
        add(1, 1)
        f.call('SetSnackBagNum', { info: [{ bag_type: 1, num: 31 }] })
        assert.equal(pet().satiety_val, 32, 'storage and threshold settings do not feed')
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('WorldMapPlayerStatus', { status: 1, arg: guid })
        const initial = structuredClone(f.state().snackBags)
        f.call('WorldMapPlayerPlayerAction', { action: 1 })
        assert.deepEqual(f.state().snackBags, initial, 'zero-cost action does not trigger auto feeding')
        for (let i = 1; i < steps; i++) action()
        assert.equal(pet().satiety_val, 31)
        assert.equal(bag().items[0].item_num, 2)
        assert.equal(cmp(balance(), F(32000000 - (steps - 1) * micro, 1000000)), 0)
        f.edit(
            (s) => {
                s.mountSnackPendingCheckpoint = true
            },
            { defer: true },
        )
        const before = structuredClone(f.state()),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            frame = f.frame('WorldMapPlayerPlayerAction', { action: 2 }),
            type = f.protocol.byName.get('CSProtoSnackBagCostNotify').rsp
        let intercepted = false
        f.protocol.encode = function (name, ...args) {
            if (name === type) {
                intercepted = true
                throw Error('mount-snack-codec')
            }
            return encode.call(this, name, ...args)
        }
        assert.throws(() => f.dispatch(frame), /mount-snack-codec/)
        assert(intercepted)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), disk)
        assert.equal(f.store.pending.get(f.session.id), pending)
        const cache = new ReplayWindow()
        let sent
        const send = () => {
            const found = cache.find(frame)
            if (found) return found
            sent = f.dispatch(frame)
            const buffers = sent.map((p) => encodeFrame(p, p.payload))
            cache.save(frame, buffers)
            return buffers
        }
        const first = send(),
            after = structuredClone(f.state())
        assert.deepEqual(send(), first)
        assert.deepEqual(f.state(), after)
        const notice = decode(sent, 6570)
        assert.equal(notice.bag_type, 1)
        assert.equal(notice.target_id, guid)
        assert.deepEqual(notice.cost_items, [{ item_id: foodId, item_num: 1 }])
        assert.equal(notice.satiety_val, score, '6570 carries recovery, not the final balance')
        assert.equal(cmp(balance(), F(32000000 - steps * micro + score * 1000000, 1000000)), 0)
        assert.equal(bag().items[0].item_num, 1)
        assert.equal(bag().items[1].item_num, 1, 'later slots are untouched after threshold is reached')
        assert.deepEqual(f.state().manualFoodProgress, before.manualFoodProgress)
        const petSync = sent.findIndex((p) => p.id === 6517),
            bagSync = sent.findIndex((p) => p.id === 6567),
            costSync = sent.findIndex((p) => p.id === 6570)
        assert(
            petSync >= 0 && bagSync > petSync && costSync > bagSync,
            'authoritative pet and bag precede effect notification',
        )
        assert.equal(JSON.parse(sql().state).snackBags[1].items[0].item_num, 1)
        const reserve = balance(),
            oldFood = f.bag(foodId)
        f.call('OperateSnackBag', { source_bag: 1, source_slot: 0, operate_type: 0 })
        assert.equal(f.bag(foodId), oldFood + 1, 'consumed food cannot be returned')
        assert.equal(cmp(balance(), reserve), 0)
        f.call('UseItem', { itemid: foodId, num: Math.ceil((100 - pet().satiety_val) / score), args: ['1', guid] })
        assert.equal(pet().satiety_val, 100)
        f.call('SetSnackBagNum', { info: [{ bag_type: 1, num: 100 }] })
        const full = action(),
            clip = decode(full, 6570)
        assert.equal(pet().satiety_val, 100)
        assert.equal(clip.satiety_val, 1, 'visible recovery is capped even when one whole portion is consumed')
        assert.equal(bag().items[1].item_num, 0)
        f.call('SetSnackBagNum', { info: [{ bag_type: 1, num: 0 }] })
        action()
        const unassignedBalance = balance()
        assert.notEqual(unassignedBalance.d, 1n)
        f.call('WorldMapPlayerStatus', { status: 0, arg: '0' })
        f.call('EnterHome', { creator_id: f.session.id })
        f.call('PetStationed', { pet_guid: guid, build_guid: 1, build_type: 1 })
        f.start(1)
        assert.equal(
            cmp(f.state().home.productionWork.pets[guid].balance, unassignedBalance),
            0,
            'new managed work adopts the exact private fraction',
        )
        assert.equal(f.state().petSatietyBalances.pets[guid], undefined)
        f.restart()
        assert.equal(cmp(f.state().home.productionWork.pets[guid].balance, unassignedBalance), 0)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
