import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { achievementFixture } from './achievement-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { specialMissRule, specialMissValue, recordSpecialMiss } from '../src/special-miss-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('actual9904/13089 perfect-dodge success crosses100, publishes before ACK and persists atomically without telemetry backfill', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'special-miss-current-')),
        file = path.join(directory, 'runtime.sqlite'),
        ids = [5030006, 5030007, 5030008]
    let f = achievementFixture('current-perfect-dodge-source', file)
    const save = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        assert(ids.every((id) => achievementCatalogue(f.tables).rules.get(id).supported))
        assert(specialMissRule(f.tables, [13089, 100]))
        assert(!specialMissRule(f.tables, [13089, 0, 100]))
        assert.equal(specialMissValue(f.tables, f.state(), [13089, 100]), 0)
        f.store.transact(f.session.id, 0, (s) => {
            s.clientBehaviour = Array.from({ length: 32 }, () => ({ key: 13089, args: [1], time: 1799999999 }))
        })
        f.call('ClientBehaviourRecord', { key: 1, args: [1] })
        assert.equal(f.state().specialMissProgress, undefined, 'old bounded telemetry is not cumulative history')
        assert.equal(specialMissValue(f.tables, f.state(), [13089, 100]), 0)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted near-threshold fixture, not a migration or100 simulated dodges.
            s.specialMissProgress = { version: 1, count: '99' }
            for (const id of ids) delete s.achievements.entries[id]
        })
        const before = f.state(),
            sql = save(),
            encode = f.protocol.encode,
            achievement = f.protocol.byName.get('CSProtoAchievementSync')
        f.protocol.encode = function (type, value) {
            if (type === achievement.rsp) throw Error('special-miss-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('ClientBehaviourRecord', { key: 13089, args: [1] }), /special-miss-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'first packet failure rolls back source and all achievement receipts')
        assert.deepEqual(save(), sql, 'first packet failure does not persist progress')
        assert.throws(
            () => f.call('ClientBehaviourRecord', { key: 13089, args: [2] }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), before)
        assert.deepEqual(save(), sql)
        const packets = f.call('ClientBehaviourRecord', { key: 13089, args: [1] }),
            syncIndex = packets.findIndex((p) => p.id === achievement.id),
            ackIndex = packets.findIndex((p) => p.id === 9904)
        assert(syncIndex >= 0 && syncIndex < ackIndex, 'achievement cache is populated before current empty ACK')
        const sync = f.protocol.decode(achievement.rsp, packets[syncIndex].payload)
        for (const id of ids) assert.deepEqual(sync.achievements.find((row) => row.id === id).count, [100])
        assert.equal(f.state().specialMissProgress.count, '100')
        assert(f.state().achievements.entries[5030006].finishTime > 0)
        assert.equal(f.state().achievements.entries[5030007].finishTime, 0)
        assert.equal(f.state().achievements.entries[5030008].finishTime, 0)
        assert.equal(JSON.parse(save().state).specialMissProgress.count, '100')
        const saturated = { specialMissProgress: { version: 1, count: '18446744073709551615' } }
        assert.equal(recordSpecialMiss({ tables: f.tables, state: saturated }, { key: 13089, args: [1] }), true)
        assert.equal(saturated.specialMissProgress.count, '18446744073709551615')
        assert.equal(specialMissValue(f.tables, saturated, [13089, 100]), 0xffffffff)
        assert.equal(recordSpecialMiss({ tables: f.tables, state: saturated }, { key: 13088, args: [1] }), false)
        assert.throws(
            () => specialMissValue(f.tables, { specialMissProgress: { version: 1, count: '01' } }, [13089, 100]),
            (e) => e.code === ErrorCode.GameConfig,
        )
        f.store.close()
        f = achievementFixture('current-perfect-dodge-source', file)
        assert.equal(f.state().specialMissProgress.count, '100')
        const login = f.entryPackets.find((p) => p.id === achievement.id)
        assert(login)
        const restored = f.protocol.decode(achievement.rsp, login.payload)
        assert.deepEqual(restored.achievements.find((r) => r.id === 5030006).count, [100])
        assert(BigInt(restored.achievements.find((r) => r.id === 5030006).finish_time) > 0n)
    } finally {
        f.store.close()
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
