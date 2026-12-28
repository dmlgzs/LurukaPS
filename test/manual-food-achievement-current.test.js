import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { achievementCatalogue, achievementLedger, achievementPoints } from '../src/achievements.js'
import { addItems } from '../src/inventory.js'
import { createPets } from '../src/pets.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'
import { manualFoodValue } from '../src/manual-food-progress.js'

test('actual6030 manual food counts consumed portions by item, syncs15039 atomically and survives private cold persistence', () => {
    const name = 'manual-food-achievement-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-manual-food-')), 'private.sqlite')
    let f = achievementFixture(name, file)
    try {
        const row = f.tables.get('achievement').find((row) => row.finishCondition === '15039#9006301#10')
        assert(row && row.param === 10)
        const [, foodId] = row.finishCondition.split('#').map(Number),
            qualityFood = 9006302,
            food = f.tables.find('food', foodId),
            item = f.tables.find('common_item', foodId),
            petId = 500297
        assert.equal(item.type, 355)
        assert.equal(item.useType, 8)
        assert.equal(f.tables.find('common_condition', 15039).name, 'EatFoodByHand')
        let guid
        // Qualified owned-wheel checkpoint, not a replay of the whole story.
        f.store.transact(f.session.id, 1800000000, (state) => {
            addItems(state, [
                { itemid: foodId, itemnum: 12 },
                { itemid: qualityFood, itemnum: 2 },
            ])
            const pet = createPets(f.tables, state, petId, 1)[0]
            guid = pet.guid
            pet.roulette_pos = 1
            pet.satiety_val = 0
        })
        const value = () => achievementLedger(f.state()).entries[row.id]?.value ?? 0,
            stock = (id) =>
                f
                    .state()
                    .player.sbag_infos.items.filter((r) => r.itemid === id)
                    .reduce((n, r) => n + r.itemnum, 0),
            heroUse = (id = foodId) => f.call('UseItem', { itemid: id, num: 1, args: ['0', '0'] })
        assert.equal(value(), 0, 'owning food is not evidence of consumption')
        const points = achievementPoints(f.tables, f.state()),
            groups = structuredClone(f.state().player.group_mgrs)
        const first = heroUse()
        assert.equal(value(), 1)
        assert.equal(stock(foodId), 11)
        assert(
            first.some((p) => p.id === 9131),
            'existing hero effect is still published',
        )
        assert(achievementCatalogue(f.tables).rules.get(row.id).supported)
        const frame = {
                id: 6030,
                seq: 100,
                payload: f.protocol.encode(f.protocol.byName.get('CSProtoUseItem').req, {
                    itemid: foodId,
                    num: 8,
                    args: ['1', guid],
                }),
            },
            replay = new ReplayWindow()
        let packets
        const send = () => {
            const cached = replay.find(frame)
            if (cached) return cached
            packets = f.game.dispatch(f.session, frame)
            const buffers = packets.map((p) => encodeFrame(p, p.payload))
            replay.save(frame, buffers)
            return buffers
        }
        const wire = send()
        assert.equal(value(), 9, 'eight consumed portions count eight, not one request')
        assert.equal(stock(foodId), 3)
        assert.equal(f.state().pets.find((pet) => pet.guid === guid).satiety_val, food.satietyScore * 8)
        assert(!packets.some((p) => p.id === 9131), 'pet satiety does not invent a hero food buff')
        const afterPet = f.state()
        assert.deepEqual(send(), wire)
        assert.deepEqual(f.state(), afterPet, 'same transport retry does not consume or count again')
        heroUse(qualityFood)
        assert.equal(value(), 9, 'the specified ordinary item does not include another quality')
        assert.equal(stock(qualityFood), 1)
        const beforeReject = f.state()
        assert.throws(() => f.call('UseItem', { itemid: foodId, num: 0, args: ['0', '0'] }))
        assert.deepEqual(f.state(), beforeReject)
        const before = f.state(),
            sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            disk = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            originalEncode = f.protocol.encode,
            response = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === response) throw Error('manual-food-achievement-codec')
                return originalEncode.call(this, type, ...args)
            }
            assert.throws(() => heroUse(), /manual-food-achievement-codec/)
            assert.deepEqual(f.state(), before, 'food, effect and progress roll back together')
            assert.deepEqual(sql(), disk)
            assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        } finally {
            f.protocol.encode = originalEncode
        }
        const final = heroUse(),
            sync = final.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id),
            receipt = achievementLedger(f.state()).entries[row.id]
        assert.equal(value(), 10)
        assert(receipt.finishTime > 0)
        assert(sync >= 0 && sync < final.findIndex((p) => p.id === 6030))
        assert.deepEqual(
            f.protocol.decode(response, final[sync].payload).achievements.find((a) => a.id === row.id).count,
            [10],
        )
        assert.equal(achievementPoints(f.tables, f.state()), points + row.achPoint)
        assert.equal(stock(foodId), 2)
        f.call('AchievementReward', { u32: row.id })
        f.call('AchievementReward', { u32: row.id })
        assert.equal(achievementLedger(f.state()).entries[row.id].claimed, true)
        heroUse()
        assert.equal(stock(foodId), 1, 'another genuine use consumes another item')
        assert.equal(value(), 10, 'completed achievement remains capped')
        assert.equal(achievementPoints(f.tables, f.state()), points + row.achPoint)
        assert.deepEqual(f.state().player.group_mgrs, groups)
        const facts = structuredClone(f.state().manualFoodProgress),
            saved = structuredClone(achievementLedger(f.state()).entries[row.id])
        assert.deepEqual(facts.byItem[foodId], { hero: 3, pet: 8 })
        const legacy = structuredClone(f.state())
        delete legacy.manualFoodProgress
        assert.equal(
            manualFoodValue(f.tables, legacy, [15039, foodId, 10]),
            0,
            'old stock and buffs are not consumption history',
        )
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(f.state().manualFoodProgress, facts)
        assert.deepEqual(achievementLedger(f.state()).entries[row.id], saved)
        const unknown = { version: 99, playerId: f.state().player.basic_info.id, byItem: facts.byItem }
        f.store.transact(f.session.id, 1800000000, (state) => {
            state.manualFoodProgress = structuredClone(unknown)
        })
        const usableStock = stock(foodId)
        heroUse()
        assert.equal(stock(foodId), usableStock - 1, 'unknown optional statistics do not prevent valid consumption')
        assert.deepEqual(f.state().manualFoodProgress, unknown, 'unknown history is preserved rather than overwritten')
        assert.deepEqual(achievementLedger(f.state()).entries[row.id], saved, 'completed progress is not revoked')
    } finally {
        f.store.close()
    }
})
