import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { achievementLedger, achievementPoints } from '../src/achievements.js'
import { ErrorCode } from '../src/error-codes.js'
import { recordUiClientBehaviour, uiClientValue } from '../src/ui-client-progress.js'

test('actual9904 Pami unit event and editor session-count snapshots earn independent goals without summing or changing saved appearance', () => {
    const name = 'ui-client-achievements-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-ui-client-goals-')), 'private.sqlite')
    let f = achievementFixture(name, file)
    try {
        const pami = f.tables.get('achievement').find((row) => row.finishCondition === '15073#1'),
            editor = f.tables.get('achievement').find((row) => row.finishCondition === '15080#10')
        assert(pami && editor)
        assert(f.tables.get('pami_talk').some((row) => row.type === 2 && row.order === 3 && row.desc))
        f.store.transact(f.session.id, 1800000000, (state) => {
            state.clientBehaviour = [{ key: 15080, args: [100], time: 1799999900 }]
        })
        const initial = f.state(),
            points = achievementPoints(f.tables, initial),
            report = (key, value) => f.call('ClientBehaviourRecord', { key, args: [value] }),
            value = (goal) => achievementLedger(f.state()).entries[goal.id]?.value ?? 0,
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        const kicked = report(15073, 1)
        assert.equal(value(pami), 1)
        assert.equal(value(editor), 0, 'unverified old telemetry is not imported as an editor session proof')
        const firstSync = kicked.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert(firstSync >= 0 && firstSync < kicked.findIndex((p) => p.id === 9904))
        for (const count of [1, 2, 3, 4]) report(15080, count)
        assert.equal(value(editor), 4, '1+2+3+4 are one page counter progression, not10 occurrences')
        for (const count of [1, 2]) report(15080, count)
        assert.equal(value(editor), 4, 'a fresh page starts at1 and does not add to an earlier page')
        report(15080, 9)
        report(15080, 9)
        assert.equal(value(editor), 9)
        assert.equal(achievementLedger(f.state()).entries[editor.id].finishTime, 0)
        for (const [key, args] of [
            [15073, [2]],
            [15080, [0]],
            [15080, [0xffffffff]],
            [15080, [1, 1]],
        ]) {
            const previous = f.state()
            assert.throws(
                () => f.call('ClientBehaviourRecord', { key, args }),
                (error) => error.code === ErrorCode.InvalidArgument,
            )
            assert.deepEqual(f.state(), previous)
        }
        const before = f.state(),
            disk = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            originalEncode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === schema) throw Error('ui-client-achievement-codec')
                return originalEncode.call(this, type, ...args)
            }
            assert.throws(() => report(15080, 10), /ui-client-achievement-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                disk,
            )
        } finally {
            f.protocol.encode = originalEncode
        }
        const final = report(15080, 10),
            sync = final.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert.equal(value(editor), 10)
        assert(achievementLedger(f.state()).entries[editor.id].finishTime > 0)
        assert(sync >= 0 && sync < final.findIndex((p) => p.id === 9904))
        assert.deepEqual(
            f.protocol.decode(schema, final[sync].payload).achievements.find((a) => a.id === editor.id).count,
            [10],
        )
        assert.equal(achievementPoints(f.tables, f.state()), points + pami.achPoint + editor.achPoint)
        report(15080, 10)
        report(15080, 1)
        assert.equal(f.state().uiClientProgress.sexSwitchPeak, 10)
        assert.equal(achievementPoints(f.tables, f.state()), points + pami.achPoint + editor.achPoint)
        assert.equal(f.state().player.basic_info.sex, initial.player.basic_info.sex)
        assert.deepEqual(f.state().player.basic_info.wardrobe, initial.player.basic_info.wardrobe)
        assert.equal(f.state().characterCustomized, initial.characterCustomized)
        assert.deepEqual(
            f.state().pamiMail,
            initial.pamiMail,
            'a local ejection report does not read, reply, claim or repair letters',
        )
        const unknown = structuredClone(f.state())
        unknown.uiClientProgress.version = 99
        const unknownBefore = structuredClone(unknown)
        assert.equal(uiClientValue(f.tables, unknown, [15080, 10]), null)
        assert.equal(recordUiClientBehaviour({ tables: f.tables, state: unknown }, { key: 15080, args: [11] }), true)
        assert.deepEqual(
            unknown,
            unknownBefore,
            'unknown optional UI history is preserved without rejecting the local action',
        )
        for (const goal of [pami, editor]) {
            f.call('AchievementReward', { u32: goal.id })
            f.call('AchievementReward', { u32: goal.id })
        }
        const facts = structuredClone(f.state().uiClientProgress),
            saved = [pami, editor].map((row) => structuredClone(achievementLedger(f.state()).entries[row.id]))
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(f.state().uiClientProgress, facts)
        assert.deepEqual(
            [pami, editor].map((row) => achievementLedger(f.state()).entries[row.id]),
            saved,
        )
    } finally {
        f.store.close()
    }
})
