import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { achievementLedger, achievementPoints } from '../src/achievements.js'
import { createPets } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import { addItems } from '../src/inventory.js'
import { captureTalentSnapshot } from '../src/capture-talent-progress.js'
import { petStateAchievementValue } from '../src/pet-state-achievements.js'
import { permanentPetGuid } from '../src/pet-guid.js'

test('actual quick formation and6533 training update carried top potential and individual favor achievements atomically', () => {
    const name = 'pet-state-achievements-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-pet-state-goals-')), 'private.sqlite')
    let f = achievementFixture(name, file)
    try {
        const rows = f.tables.get('achievement'),
            talent = rows.find((row) => row.finishCondition === '15041#6#3'),
            favor = rows.find((row) => row.finishCondition === '13093#10#1'),
            fruit = f.tables.find('pet_feed_item', 1700001),
            attack7 = f.tables.get('pet_talent_upgrade').find((r) => r.attrId === 1 && r.level === 7),
            favor9 = f.tables.get('pet_favorability').find((row) => row.level === 9)
        assert(talent && favor && fruit.param === '1#100')
        let heroes, pets
        // Qualified permanent roster/training checkpoint, not chapter replay.
        f.store.transact(f.session.id, 1800000000, (state) => {
            const owned = new Set(state.player.heros_info.heros.map((h) => h.conf_id)),
                choices = f.tables
                    .get('hero')
                    .filter((r) => r.isUsable === 1 && !owned.has(r.id))
                    .slice(0, 2)
            assert.equal(choices.length, 2)
            grantRewards(
                f.tables,
                state,
                choices.map((r) => ({ itemtype: 1, itemid: r.id, itemnum: 1 })),
            )
            heroes = [
                state.player.group_mgrs.find((m) => m.type === 1).groups[0].heros[0].hero_id,
                ...choices.map((r) => state.player.heros_info.heros.find((h) => h.conf_id === r.id).guid),
            ]
            assert.equal(new Set(heroes).size, 3)
            const created = createPets(f.tables, state, 500297, 4)
            pets = created.map((p) => p.guid)
            for (const [index, pet] of created.entries()) {
                pet.comprehension = pet.comprehension.map((old) => {
                    const level = old.attr_id === 7 ? 7 : old.attr_id === 1 ? (index === 2 ? 7 : 8) : 5,
                        row = f.tables
                            .get('pet_talent_upgrade')
                            .find((r) => r.attrId === old.attr_id && r.level === level)
                    return {
                        ...old,
                        level,
                        value: row.InterA,
                        cur_exp: index === 2 && old.attr_id === 1 ? attack7.nextExpVal - 100 : 0,
                        init_level: 1,
                    }
                })
                pet.grade = 1 // Species rarity must not substitute for potential.
                pet.favor_lv = 1
                pet.favor_val = 0
            }
            const selected = created[2]
            selected.favor_lv = 9
            selected.favor_val = favor9.exp - 1
            addItems(state, [{ itemid: fruit.id, itemnum: 2 }])
        })
        const pet = (index) => f.state().pets.find((p) => p.guid === pets[index]),
            progress = (row) => achievementLedger(f.state()).entries[row.id]?.value ?? 0,
            request = (indices) => ({
                type: 1,
                id: 1,
                infos: indices.map((p, index) => ({ hero_guid: heroes[index], pet_guid: pets[p] })),
            }),
            training = { pet_id: pets[2], items: [{ item_id: fruit.id, item_num: 1 }] }
        assert.equal(captureTalentSnapshot(f.tables, pet(0)).talent_id, 6)
        assert.equal(captureTalentSnapshot(f.tables, pet(1)).talent_id, 6)
        assert.equal(captureTalentSnapshot(f.tables, pet(2)).talent_id, 5)
        assert.equal(captureTalentSnapshot(f.tables, pet(2)).total_iv, 12)
        const first = f.call('QuickChangeGroupInfo', request([0, 1, 2]))
        assert(first.some((p) => p.id === f.protocol.byName.get('CSProtoQuickChangeGroupInfo').id))
        assert.equal(progress(talent), 2, 'the uncarried fourth top-tier pet does not count')
        assert.equal(progress(favor), 0, 'favor EXP and several lower-level pets are not level10')
        const diagnostic = structuredClone(f.state()),
            originalDiagnostic = structuredClone(diagnostic),
            active = diagnostic.player.group_mgrs
                .find((manager) => manager.type === 1)
                .groups.find((group) => group.id === 1)
        active.heros.push({ ...active.heros[0] })
        assert.equal(
            petStateAchievementValue(f.tables, diagnostic, [15041, 6, 3]),
            2,
            'duplicate slots do not create another pet',
        )
        diagnostic.pets.find((p) => p.guid === pets[0]).trial = true
        diagnostic.pets.find((p) => p.guid === pets[0]).favor_lv = 10
        diagnostic.pets.find((p) => p.guid === pets[1]).guid = permanentPetGuid(diagnostic.player.basic_info.id + 1, 1)
        assert.equal(petStateAchievementValue(f.tables, diagnostic, [15041, 6, 3]), 0)
        assert.equal(
            petStateAchievementValue(f.tables, diagnostic, [13093, 10, 1]),
            0,
            'trial and foreign pets do not qualify',
        )
        // A higher, unknown level cannot qualify. Read the curve for rule
        // validation and counting, never once per owned pet.
        diagnostic.pets.find((p) => p.guid === pets[2]).favor_lv = 11
        diagnostic.pets.find((p) => p.guid === pets[3]).favor_lv = 10
        let reads = 0
        const observed = Object.create(f.tables)
        observed.get = (name) => {
            if (name === 'pet_favorability') reads++
            return f.tables.get(name)
        }
        assert.equal(petStateAchievementValue(observed, diagnostic, [13093, 10, 1]), 1)
        assert(reads <= 2)
        assert.deepEqual(f.state(), originalDiagnostic, 'diagnostic clones never alter the qualified real test roster')
        const points = achievementPoints(f.tables, f.state()),
            before = f.state(),
            disk = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            originalEncode = f.protocol.encode,
            response = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === response) throw Error('pet-state-goal-codec')
                return originalEncode.call(this, type, ...args)
            }
            assert.throws(() => f.call('LvUpComprehension', training), /pet-state-goal-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                disk,
            )
        } finally {
            f.protocol.encode = originalEncode
        }
        const packets = f.call('LvUpComprehension', training),
            index = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id),
            sync = f.protocol.decode(response, packets[index].payload).achievements
        assert.equal(pet(2).favor_lv, 10)
        assert.equal(captureTalentSnapshot(f.tables, pet(2)).talent_id, 6)
        assert.equal(captureTalentSnapshot(f.tables, pet(2)).total_iv, 18)
        assert.equal(pet(2).comprehension.find((c) => c.attr_id === 1).init_level, 1)
        assert(index >= 0 && index < packets.findIndex((p) => p.id === 6533))
        for (const [row, value] of [
            [talent, 3],
            [favor, 1],
        ]) {
            assert.deepEqual(sync.find((a) => a.id === row.id).count, [value])
            assert.equal(progress(row), value)
            assert(achievementLedger(f.state()).entries[row.id].finishTime > 0)
            f.call('AchievementReward', { u32: row.id })
        }
        assert.equal(achievementPoints(f.tables, f.state()), points + talent.achPoint + favor.achPoint)
        f.call('QuickChangeGroupInfo', request([0]))
        assert.equal(progress(talent), 3, 'completed team achievement remains earned after unbinding')
        const saved = [talent, favor].map((r) => structuredClone(achievementLedger(f.state()).entries[r.id]))
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(
            [talent, favor].map((r) => achievementLedger(f.state()).entries[r.id]),
            saved,
        )
    } finally {
        f.store.close()
    }
})
