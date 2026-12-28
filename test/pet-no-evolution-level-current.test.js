import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { createPets } from '../src/pets.js'
import { addItems } from '../src/inventory.js'
import { creditLinkPower, syncLinkPower } from '../src/currency.js'
import { achievementLedger, achievementPoints } from '../src/achievements.js'
import { maximumLevel } from '../src/handlers/progression.js'
import { petStateAchievementValue } from '../src/pet-state-achievements.js'

test('actual6510 then6509 excludes evolved level100 while a fresh rank1 pet earns16020 with atomic sync and cold persistence', () => {
    const name = 'pet-no-evo-level-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-pet-no-evo-')), 'private.sqlite')
    let f = achievementFixture(name, file)
    try {
        const goal = f.tables.get('achievement').find((r) => r.finishCondition === '16020#100#1'),
            level = f.tables.get('pet_level').find((r) => r.lv === 99),
            material = f.tables.find('common_item', 402000),
            gain = Number(material.useFunction),
            curve = f.tables.get('pet_level')
        assert(goal && goal.achPoint === 10 && gain > 0 && level.exp >= gain)
        assert.equal(
            maximumLevel(curve, 70),
            100,
            'current table admits this checkpoint without a fabricated player level',
        )
        let guids
        f.store.transact(f.session.id, 1800000000, (state) => {
            state.player.basic_info.lv = 70
            // This isolated level-100 checkpoint also needs sufficient
            // link power. A level-only account is now subject to decay.
            syncLinkPower(f.tables, state)
            const power = Number(state.player.attr_infos.attrs.find((a) => a.attr_id === 22).attr_val)
            if (power < 100) creditLinkPower(f.tables, state, 100 - power)
            const pets = createPets(f.tables, state, 500002, 2)
            guids = pets.map((pet) => pet.guid)
            for (const pet of pets) {
                assert.equal(pet.rank, 1, 'the real current factory starts the ancestry counter')
                pet.lv = 99
                pet.exp = level.exp - gain
            }
            addItems(state, [{ itemid: material.id, itemnum: 2 }])
        })
        const selected = (i) => f.state().pets.find((p) => p.guid === guids[i]),
            value = () => achievementLedger(f.state()).entries[goal.id]?.value ?? 0,
            stock = () =>
                f
                    .state()
                    .player.sbag_infos.items.filter((r) => r.itemid === material.id)
                    .reduce((n, r) => n + r.itemnum, 0),
            request = (i) => ({ pet_id: guids[i], items: [{ item_id: material.id, item_num: 1 }] })
        f.call('RankUpPet', { u64: guids[0] })
        assert.equal(selected(0).rank, 2)
        assert.equal(f.state().petEvolutionHistory[guids[0]].length, 1)
        f.call('LvUpPet', request(0))
        assert.equal(selected(0).lv, 100)
        assert.equal(value(), 0, 'a real evolution cannot be hidden by current level or form')
        assert.equal(stock(), 1)
        const checkpoint = f.state(),
            missing = structuredClone(checkpoint),
            contradiction = structuredClone(checkpoint),
            temporary = structuredClone(checkpoint)
        Object.assign(
            missing.pets.find((p) => p.guid === guids[1]),
            { lv: 100 },
        )
        delete missing.pets.find((p) => p.guid === guids[1]).rank
        assert.equal(
            petStateAchievementValue(f.tables, missing, [16020, 100, 1]),
            0,
            'missing old ancestry is not manufactured as no evolution',
        )
        contradiction.pets.find((p) => p.guid === guids[0]).rank = 1
        assert.equal(
            petStateAchievementValue(f.tables, contradiction, [16020, 100, 1]),
            0,
            'a positive evolution receipt overrides a conflicting zero-step counter',
        )
        Object.assign(
            temporary.pets.find((p) => p.guid === guids[1]),
            { lv: 100, trial: true },
        )
        assert.equal(
            petStateAchievementValue(f.tables, temporary, [16020, 100, 1]),
            0,
            'temporary maximum-level actors cannot earn a permanent goal',
        )
        assert.deepEqual(f.state(), checkpoint)
        const before = f.state(),
            disk = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            points = achievementPoints(f.tables, before),
            originalEncode = f.protocol.encode,
            response = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === response) throw Error('no-evo-level-achievement-codec')
                return originalEncode.call(this, type, ...args)
            }
            assert.throws(() => f.call('LvUpPet', request(1)), /no-evo-level-achievement-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                disk,
            )
        } finally {
            f.protocol.encode = originalEncode
        }
        const packets = f.call('LvUpPet', request(1)),
            sync = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id),
            ack = packets.findIndex((p) => p.id === 6509)
        assert.equal(selected(1).lv, 100)
        assert.equal(selected(1).rank, 1)
        assert.equal(selected(1).exp, 0)
        assert.equal(stock(), 0)
        assert.equal(value(), 1)
        assert(achievementLedger(f.state()).entries[goal.id].finishTime > 0)
        assert(sync >= 0 && sync < ack)
        assert.deepEqual(
            f.protocol.decode(response, packets[sync].payload).achievements.find((r) => r.id === goal.id).count,
            [1],
        )
        assert.equal(achievementPoints(f.tables, f.state()), points + goal.achPoint)
        assert.deepEqual(f.protocol.decode(f.protocol.byId.get(6509).rsp, packets[ack].payload).rewards, [])
        f.call('AchievementReward', { u32: goal.id })
        f.call('AchievementReward', { u32: goal.id })
        const saved = structuredClone(achievementLedger(f.state()).entries[goal.id])
        f.call('RankUpPet', { u64: guids[1] })
        assert.equal(selected(1).rank, 2)
        assert.deepEqual(
            achievementLedger(f.state()).entries[goal.id],
            saved,
            'later evolution does not revoke a legitimately earned achievement',
        )
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(achievementLedger(f.state()).entries[goal.id], saved)
        assert.equal(f.state().pets.find((p) => p.guid === guids[1]).rank, 2)
        assert.equal(achievementPoints(f.tables, f.state()), points + goal.achPoint)
    } finally {
        f.store.close()
    }
})
