import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { createCustomOrnaments } from '../src/ornaments.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { achievementLedger, achievementPoints } from '../src/achievements.js'
import { ornamentProgressValue } from '../src/ornament-progress.js'

test('real five-slot wear and6034 final six-star upgrade earn15034 atomically without substituting loose or five-star equipment', () => {
    const name = 'ornament-full-max-star-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-full-star-')), 'private.sqlite')
    let f = achievementFixture(name, file)
    try {
        const goal = f.tables.get('achievement').find((r) => r.finishCondition === '15034#5#1'),
            finalStar = f.tables.get('accessory_upgrade').find((r) => r.rarity === 4 && r.grade === 6)
        assert(goal && finalStar && goal.achPoint === 10)
        let worn, donors, spare, hero
        f.store.transact(f.session.id, 1800000000, (state) => {
            qualifyCurrentCombatWorld(f.tables, state)
            state.player.basic_info.lv = 30
            state.ornaments = []
            for (const h of state.player.heros_info.heros) h.oguid = Array(5).fill(0)
            hero = state.player.group_mgrs.find((m) => m.type === 1).groups[0].control
            worn = []
            for (let slot = 1; slot <= 5; slot++) {
                const custom = f.tables.get('accessory_customed').find((r) => {
                    const item = f.tables.find('accessory', r.accessoryId)
                    return item?.rarity === 4 && item.type === slot && !r.grade
                })
                assert(custom)
                const made = createCustomOrnaments(
                    f.tables,
                    state,
                    custom.id,
                    slot === 1 ? finalStar.count + 2 : 1,
                    () => 0,
                )
                // Qualified finished pieces isolate one final real upgrade;
                // this is not a replay of every preceding star/material chain.
                made[0].grade = slot === 1 ? 5 : 6
                worn.push(made[0].guid)
                if (slot === 1) {
                    donors = made.slice(1, -1).map((item) => item.guid)
                    spare = made.at(-1).guid
                    made.at(-1).grade = 6
                }
            }
            grantRewards(f.tables, state, parseRewards(finalStar.cost))
        })
        const value = () => achievementLedger(f.state()).entries[goal.id]?.value ?? 0,
            item = (guid) => f.state().ornaments.find((r) => r.guid === guid)
        f.call('SetLockOrnament', { guid: worn[0], lock: false })
        for (const ornament_guid of worn) f.call('MoveOrnament', { hero_id: hero, ornament_guid })
        assert.equal(item(worn[0]).grade, 5)
        assert.equal(item(spare).grade, 6)
        assert.equal(item(spare).wear_hero, '0')
        assert.equal(value(), 0, 'loose six-star inventory cannot replace the worn five-star slot')
        const request = { target_guid: worn[0], material_guids: donors },
            before = f.state(),
            points = achievementPoints(f.tables, before),
            disk = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            originalEncode = f.protocol.encode,
            response = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === response) throw Error('full-star-achievement-codec')
                return originalEncode.call(this, type, ...args)
            }
            assert.throws(() => f.call('OrnamentGradeUp', request), /full-star-achievement-codec/)
            assert.deepEqual(f.state(), before, 'star, donors, costs and achievement commit atomically')
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                disk,
            )
        } finally {
            f.protocol.encode = originalEncode
        }
        const packets = f.call('OrnamentGradeUp', request),
            sync = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert.equal(item(worn[0]).grade, 6)
        assert(donors.every((guid) => !item(guid)))
        assert(item(spare), 'the unselected sixth-star spare is not consumed')
        assert.equal(value(), 1)
        assert(achievementLedger(f.state()).entries[goal.id].finishTime > 0)
        assert(sync >= 0 && sync < packets.findIndex((p) => p.id === 6034))
        assert.deepEqual(
            f.protocol.decode(response, packets[sync].payload).achievements.find((a) => a.id === goal.id).count,
            [1],
        )
        assert.equal(achievementPoints(f.tables, f.state()), points + goal.achPoint)
        const qualified = f.state(),
            broken = structuredClone(qualified),
            duplicate = structuredClone(qualified),
            lowerMaximum = structuredClone(qualified)
        broken.ornaments.find((r) => r.guid === worn[0]).wear_hero = '0'
        duplicate.player.heros_info.heros.find((h) => h.guid === hero).oguid[1] = worn[0]
        assert.equal(ornamentProgressValue(f.tables, broken, [15034, 5, 1]), 0)
        assert.equal(
            ornamentProgressValue(f.tables, duplicate, [15034, 5, 1]),
            0,
            'a repeated GUID cannot fill a different equipment slot',
        )
        const low = f.tables.get('accessory_customed').find((r) => {
            const config = f.tables.find('accessory', r.accessoryId)
            return config?.rarity === 0 && config.type === 1 && !r.grade
        })
        assert(low)
        const [lowItem] = createCustomOrnaments(f.tables, lowerMaximum, low.id, 1, () => 0)
        lowItem.grade = 1
        lowItem.wear_hero = hero
        lowerMaximum.ornaments.find((r) => r.guid === worn[0]).wear_hero = '0'
        lowerMaximum.player.heros_info.heros.find((h) => h.guid === hero).oguid[0] = lowItem.guid
        assert.equal(
            ornamentProgressValue(f.tables, lowerMaximum, [15034, 5, 1]),
            0,
            'a low-rarity one-star maximum is not the required top star tier',
        )
        assert.deepEqual(f.state(), qualified)
        f.call('AchievementReward', { u32: goal.id })
        f.call('AchievementReward', { u32: goal.id })
        const saved = structuredClone(achievementLedger(f.state()).entries[goal.id])
        f.call('RemoveOrnament', { hero_id: hero, type: 1 })
        assert.equal(ornamentProgressValue(f.tables, f.state(), [15034, 5, 1]), 0)
        assert.deepEqual(achievementLedger(f.state()).entries[goal.id], saved)
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(achievementLedger(f.state()).entries[goal.id], saved)
        assert.equal(achievementPoints(f.tables, f.state()), points + goal.achPoint)
    } finally {
        f.store.close()
    }
})
