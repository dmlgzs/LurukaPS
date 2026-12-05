import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { achievementCatalogue, achievementLedger, achievementPoints } from '../src/achievements.js'
import {
    compileAchievementConditionProgram,
    achievementConditionProgramValue,
} from '../src/achievement-condition-program.js'
import { parseAchievementExpression } from '../src/achievement-expression.js'
import { permanentPetGuid } from '../src/pet-guid.js'

test('current HavePet table alternatives complete through ordinary grant and evolution using one shared condition program', () => {
    const name = 'have-pet-condition-program',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-have-pet-expression-')), 'private.sqlite')
    let f = achievementFixture(name, file)
    const receipt = (id) => achievementLedger(f.state()).entries[id],
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        const rows = f.tables.get('achievement').filter((r) => r.finishCondition.includes('12040#')),
            first = f.tables.find('achievement', 4020005),
            second = f.tables.find('achievement', 4020006),
            model = achievementCatalogue(f.tables)
        assert.equal(rows.length, 2)
        assert(model.rules.get(first.id).conditionProgram && model.rules.get(second.id).conditionProgram)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
        })
        assert(!receipt(first.id)?.finishTime && !receipt(second.id)?.finishTime)
        const encode = f.protocol.encode,
            sync = f.protocol.byName.get('CSProtoAchievementSync'),
            command = { command: Buffer.from('give 5 500262 1').toString('base64') },
            before = f.state(),
            disk = sql()
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === sync.rsp) throw Error('have-pet-expression-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('GMCommand', command), /have-pet-expression-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const frames = f.call('GMCommand', command),
            packet = frames.find((p) => p.id === sync.id),
            achievement = f.protocol.decode(sync.rsp, packet.payload).achievements.find((r) => r.id === first.id),
            pet = f.state().pets.find((p) => p.config_id === 500262)
        assert.deepEqual(achievement.count, [1])
        assert(receipt(first.id).finishTime > 0)
        assert(!receipt(second.id)?.finishTime)
        const program = model.rules.get(first.id).conditionProgram,
            trial = structuredClone(f.state())
        trial.pets.find((p) => p.guid === pet.guid).trial = true
        assert.equal(achievementConditionProgramValue(f.tables, trial, program).value, 0)
        const foreign = structuredClone(f.state())
        foreign.pets.find((p) => p.guid === pet.guid).guid = permanentPetGuid(foreign.player.basic_info.id + 1, 1)
        assert.equal(achievementConditionProgramValue(f.tables, foreign, program).value, 0)
        assert.equal(
            compileAchievementConditionProgram(
                f.tables,
                parseAchievementExpression('(12040#7#500262#1)||(99999#1)'),
                1,
            ),
            null,
        )
        f.call('AchievementReward', { u32: first.id })
        f.store.transact(f.session.id, 0, (s) => {
            const owned = s.pets.find((p) => p.guid === pet.guid)
            owned.lv = f.tables.get('pet_rank').find((r) => r.petId === owned.config_id).levelNeed
        })
        f.call('RankUpPet', { u64: pet.guid })
        assert.equal(f.state().pets.find((p) => p.guid === pet.guid).config_id, 500263)
        assert(receipt(second.id).finishTime > 0)
        assert(receipt(first.id).claimed, 'completed ownership need not still be present after evolution')
        // Grant/evolution can legitimately finish other goals too. Points
        // are earned at completion, not manufactured again by claiming.
        const earned = achievementPoints(f.tables, f.state())
        f.call('AchievementReward', { u32: second.id })
        f.call('AchievementReward', { u32: second.id })
        assert(receipt(first.id).claimed && receipt(second.id).claimed)
        assert.equal(achievementPoints(f.tables, f.state()), earned)
        const saved = [first, second].map((r) => structuredClone(receipt(r.id)))
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(
            [first, second].map((r) => receipt(r.id)),
            saved,
        )
    } finally {
        f.store.close()
    }
})
