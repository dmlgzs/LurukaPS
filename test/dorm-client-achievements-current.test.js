import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { homeMapId, activeDormVisit } from '../src/home-dorm.js'
import { achievementLedger, achievementPoints } from '../src/achievements.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'
import { ErrorCode } from '../src/error-codes.js'
import { dormClientValue, recordDormClientBehaviour } from '../src/dorm-client-progress.js'

// Historical type1 producer contract remains a controlled fixture. Runtime
// authority follows the current table(type0 uses6218),never this override.
const legacyFixture = (name, file) =>
    achievementFixture(name, file, {
        prepareTables(tables) {
            for (const row of tables.get('common_condition')) if ([15075, 15076, 15077].includes(row.id)) row.type = 1
        },
    })

test('actual dorm entry and typed9904 reports settle three client achievements without replay, bulk, role or old-tail inflation', () => {
    const name = 'dorm-client-achievements-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-dorm-client-goals-')), 'private.sqlite')
    let f = legacyFixture(name, file)
    try {
        const roleId = 101003,
            buildGuid = 9001,
            goals = ['15075#1', '15076', '15077#0#100'].map((text) =>
                f.tables.get('achievement').find((r) => r.finishCondition === text),
            )
        assert(goals.every(Boolean))
        let heroGuid
        f.store.transact(f.session.id, 1800000000, (state) => {
            grantRewards(f.tables, state, [{ itemtype: 1, itemid: roleId, itemnum: 1 }])
            heroGuid = state.player.heros_info.heros.find((hero) => hero.conf_id === roleId).guid
            const spawn = f.tables
                .get('world_borthpos')
                .find((row) => row.cityId === homeMapId(f.tables) && row.mainPoint === 1)
            assert(spawn)
            Object.assign(state.world, f.tables.position(spawn))
            // Qualified placed-house checkpoint, not a complete home build run.
            state.home.builds.push({
                guid: buildGuid,
                build_id: 50011,
                build_type: 5,
                status: 1,
                locate: { block_id: 101, anchor: 7405623, direction: 0 },
            })
            const stock = state.home.inventory.find((r) => r.build_id === 50011)
            if (stock) {
                stock.total_num++
                stock.used_num++
            } else state.home.inventory.push({ build_id: 50011, total_num: 1, used_num: 1, unlock: true })
            state.clientBehaviour = Array.from({ length: 32 }, () => ({
                key: 15077,
                args: [roleId, 1],
                time: 1799999900,
            }))
        })
        f.call('HomeDormCheckIn', { build_guid: buildGuid, dorm_index: 1, hero_in: heroGuid, hero_out: '0' })
        f.call('HomeDormEnter', { build_guid: buildGuid, hero_id: heroGuid })
        assert.equal(activeDormVisit(f.tables, f.state()).hero_id, heroGuid)
        const value = (row) => achievementLedger(f.state()).entries[row.id]?.value ?? 0,
            report = (key, args) => f.call('ClientBehaviourRecord', { key, args }),
            points = achievementPoints(f.tables, f.state())
        const first = report(15075, [1])
        assert.equal(value(goals[0]), 1)
        assert.equal(value(goals[2]), 0, 'the bounded old telemetry tail is not cumulative history')
        const firstSync = first.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert(firstSync >= 0 && firstSync < first.findIndex((p) => p.id === 9904))
        const entered = report(15076, [1]),
            enteredSync = entered.find((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert.deepEqual(
            f.protocol
                .decode(f.protocol.byName.get('CSProtoAchievementSync').rsp, enteredSync.payload)
                .achievements.find((a) => a.id === goals[1].id).count,
            [1],
        )
        assert.equal(value(goals[1]), 1)
        report(15077, [roleId, 1])
        assert.equal(value(goals[2]), 1)
        for (const args of [
            [roleId, 2],
            [roleId + 1, 1],
        ]) {
            const previous = f.state()
            assert.throws(
                () => report(15077, args),
                (error) => error.code === ErrorCode.InvalidArgument,
            )
            assert.deepEqual(f.state(), previous)
        }
        f.store.transact(f.session.id, 1800000000, (state) => {
            // Trusted99 earlier accepted occurrences isolate the threshold.
            state.dormClientProgress.byHero[roleId].interactions = 99
        })
        const before = f.state(),
            disk = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            originalEncode = f.protocol.encode,
            response = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === response) throw Error('dorm-client-achievement-codec')
                return originalEncode.call(this, type, ...args)
            }
            assert.throws(() => report(15077, [roleId, 1]), /dorm-client-achievement-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                disk,
            )
        } finally {
            f.protocol.encode = originalEncode
        }
        const frame = {
                id: 9904,
                seq: 50000,
                payload: f.protocol.encode(f.protocol.byName.get('CSProtoClientBehaviourRecord').req, {
                    key: 15077,
                    args: [roleId, 1],
                }),
            },
            cache = new ReplayWindow()
        let packets
        const send = () => {
            const hit = cache.find(frame)
            if (hit) return hit
            packets = f.game.dispatch(f.session, frame)
            const buffers = packets.map((p) => encodeFrame(p, p.payload))
            cache.save(frame, buffers)
            return buffers
        }
        const wire = send(),
            after = f.state(),
            sync = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert.equal(value(goals[2]), 100)
        assert(sync >= 0 && sync < packets.findIndex((p) => p.id === 9904))
        assert.deepEqual(
            f.protocol.decode(response, packets[sync].payload).achievements.find((a) => a.id === goals[2].id).count,
            [100],
        )
        assert.deepEqual(send(), wire)
        assert.deepEqual(f.state(), after)
        assert.equal(achievementPoints(f.tables, f.state()), points + goals.reduce((sum, r) => sum + r.achPoint, 0))
        for (const goal of goals) {
            assert(achievementLedger(f.state()).entries[goal.id].finishTime > 0)
            f.call('AchievementReward', { u32: goal.id })
            f.call('AchievementReward', { u32: goal.id })
        }
        const progress = structuredClone(f.state().dormClientProgress)
        const unknown = structuredClone(f.state())
        unknown.dormClientProgress.version = 99
        const unknownBefore = structuredClone(unknown)
        assert.equal(dormClientValue(f.tables, unknown, [15076]), null)
        assert.equal(recordDormClientBehaviour({ tables: f.tables, state: unknown }, { key: 15076, args: [1] }), true)
        assert.deepEqual(
            unknown,
            unknownBefore,
            'unknown optional history stays intact and does not reject the declared UI action',
        )
        f.call('HomeDormQuit')
        const outside = f.state()
        assert.throws(
            () => report(15076, [1]),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), outside)
        const saved = goals.map((r) => structuredClone(achievementLedger(f.state()).entries[r.id]))
        f.store.close()
        f = legacyFixture(name, file)
        assert.deepEqual(f.state().dormClientProgress, progress)
        assert.deepEqual(
            goals.map((r) => achievementLedger(f.state()).entries[r.id]),
            saved,
        )
    } finally {
        f.store.close()
    }
})
