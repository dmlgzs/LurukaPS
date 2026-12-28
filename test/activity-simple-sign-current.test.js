import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loginDayFixture } from './login-day-fixture.js'
import { Game } from '../src/game.js'
import { Store } from '../src/store.js'
import { ErrorCode } from '../src/error-codes.js'

test('simple-sign current rewards count only new accepted entry days inside their window and retain claims across rollback and cold login', () => {
    const name = 'simple-sign-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-simple-sign-')), 'private.sqlite'),
        start = Date.UTC(2026, 11, 4, 19, 59, 50) / 1000,
        f = loginDayFixture(name, file, start),
        activityId = 350001,
        rewardIds = [350001001, 350001002, 350001003],
        sync = f.protocol.byName.get('CSProtoActivitySync'),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        row = (packets) =>
            packets
                .filter((p) => p.id === sync.id)
                .map(decode)
                .flatMap((p) => p.activitys)
                .find((r) => r.id === activityId),
        states = (packets) => row(packets).rewards.map((r) => r.state),
        currentStates = () =>
            f.game.activities
                .snapshot(structuredClone(f.state()), f.now())
                .activitys.find((r) => r.id === activityId)
                .rewards.map((r) => r.state),
        claim = (ids) => f.call('ActivityReward', { activity_id: activityId, reward_id_list: ids }),
        ack = (packets, name) => decode(packets.find((p) => p.id === f.protocol.byName.get('CSProto' + name).id)),
        sql = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.id),
        encode = f.protocol.encode
    let cold,
        originalClosed = false
    try {
        assert.equal(f.state().starterProfile.mode, 'normal')
        const parent = f.tables.find('game_events', activityId)
        assert.equal(parent.type, 350)
        assert.equal(parent.timelimit, 100018)
        assert.equal(f.tables.find('common_condition', 16083).name, 'PlayerLoginInTimelimtCum')
        for (const [i, id] of rewardIds.entries()) {
            const definition = f.tables.find('game_events_reward', id)
            assert.equal(definition.groupId, activityId)
            assert.equal(definition.finishCondition, '16083|100018|' + (i + 1))
            assert.equal(definition.para, 1)
        }
        f.edit((s) => {
            // Trusted UI/story qualification and legacy general-login counter.
            // There is no trusted limited-window history to backfill from it.
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1 }]
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            s.loginDayProgress = {
                version: 1,
                timezoneHours: 8,
                resetHour: 4,
                firstDay: f.day() - 99,
                lastDay: f.day() - 1,
                totalDays: 99,
                streakDays: 1,
                longestStreak: 1,
                revision: 99,
            }
        })
        const first = f.enter()
        assert.deepEqual(states(first), [1, 0, 0], 'one real entry, not99 legacy days, unlocks the first reward')
        assert.deepEqual(
            row(first).rewards.map((r) => r.val),
            [1, 1, 1],
        )
        assert.equal(f.state().loginDayProgress.totalDays, 100)
        assert.deepEqual(states(f.enter('EnterGame', { reconnect: true })), [1, 0, 0])
        f.call('Ping')
        assert.deepEqual(currentStates(), [1, 0, 0])

        const beforeClaim = f.state(),
            diskClaim = sql(),
            rewardType = f.protocol.byName.get('CSProtoActivityReward').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === rewardType) throw Error('simple-sign-claim-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => claim([rewardIds[0]]), /simple-sign-claim-codec/)
        assert.deepEqual(f.state(), beforeClaim)
        assert.deepEqual(sql(), diskClaim)
        f.protocol.encode = encode
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(11902).rsp) throw Error('skin-unlock-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => claim([rewardIds[0]]), /skin-unlock-codec/)
        assert.deepEqual(f.state(), beforeClaim)
        assert.deepEqual(sql(), diskClaim)
        f.protocol.encode = encode
        const paid = claim([rewardIds[0]])
        assert.deepEqual(
            ack(paid, 'ActivityReward').rewards.map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum })),
            [{ itemtype: 39, itemid: 1070011, itemnum: 1 }],
        )
        const skin = f.tables.get('hero_clothing').find((r) => r.clothingid === 1070011)
        assert(skin)
        assert(Object.values(f.state().unlockedHeroSkins).some((ids) => ids.includes(skin.clothingid)))
        const rewardId = f.protocol.byName.get('CSProtoActivityReward').id
        assert.deepEqual(
            paid.map((p) => p.id).filter((id) => [9790, 11901, 11902, rewardId].includes(id)),
            [11901, 11902, rewardId],
        )
        const ownership = decode(paid.find((p) => p.id === 11901))
        assert.deepEqual(ownership.hero_skin_info, [
            { hero_id: String(skin.hero), skin_id: f.state().unlockedHeroSkins[skin.hero] },
        ])
        assert.equal(decode(paid.find((p) => p.id === 11902)).skin_id, skin.clothingid)
        assert.deepEqual(
            decode(paid.find((p) => p.id === sync.id)).activitys.map((r) => r.id),
            [activityId],
        )
        const repeated = claim([rewardIds[0]])
        assert.deepEqual(ack(repeated, 'ActivityReward').rewards, [])
        assert(!repeated.some((p) => p.id === 11902))

        f.time(start + 20)
        assert.deepEqual(currentStates(), [2, 0, 0], 'online rollover alone does not create a login')
        f.game.tick(f.id)
        assert.equal(f.protocol.byId.has(5009), false)
        assert.throws(
            () => f.game.dispatch(f.session(), { id: 5009, seq: 1, payload: Buffer.alloc(0) }),
            (error) => error.code === ErrorCode.InvalidProtoID,
        )
        assert.deepEqual(currentStates(), [2, 0, 0], 'retired5009 cannot create a player login')
        const beforeEntry = f.state(),
            diskEntry = sql()
        f.protocol.encode = function (type, ...args) {
            if (type === sync.rsp) throw Error('simple-sign-entry-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.enter(), /simple-sign-entry-codec/)
        assert.deepEqual(f.state(), beforeEntry)
        assert.deepEqual(sql(), diskEntry)
        f.protocol.encode = encode
        const dayTwo = f.enter()
        assert.deepEqual(states(dayTwo), [2, 1, 0])
        assert.deepEqual(
            row(dayTwo).rewards.map((r) => r.val),
            [1, 2, 2],
        )
        const other = decode(dayTwo.find((p) => p.id === sync.id)).activitys.find((r) => r.id === 350003)
        assert.deepEqual(
            other.rewards.map((r) => [r.val, r.state]),
            [
                [1, 1],
                [2, 1],
                [2, 0],
            ],
        )
        const second = claim([rewardIds[1]])
        assert.deepEqual(
            ack(second, 'ActivityReward').rewards.map(({ itemtype, itemid }) => ({ itemtype, itemid })),
            [{ itemtype: 34, itemid: 50002 }],
        )
        assert(f.state().unlockedClothes.includes(50002))
        assert.deepEqual(
            second.map((p) => p.id).filter((id) => [9790, 11901, 11902].includes(id)),
            [9790],
        )
        const denied = f.state()
        assert.throws(
            () => claim([rewardIds[2]]),
            (error) => error.code === ErrorCode.ActivityRewardStateError,
        )
        assert.deepEqual(f.state(), denied)

        f.time(start + 20 + 86400)
        const knownDays = structuredClone(f.state().activityLoginDays),
            future = { version: 2, opaque: { keep: 'future-source' } }
        f.edit((s) => {
            s.activityLoginDays = structuredClone(future)
        })
        assert.deepEqual(states(f.enter()), [2, 2, 0], 'unknown optional statistics do not block main entry')
        assert.deepEqual(f.state().activityLoginDays, future)
        const unsupported = f.state(),
            unsupportedSql = sql()
        assert.throws(
            () => claim([rewardIds[2]]),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        assert.deepEqual(f.state(), unsupported)
        assert.deepEqual(sql(), unsupportedSql)
        f.edit((s) => {
            s.activityLoginDays = knownDays
        })
        assert.deepEqual(states(f.enter()), [2, 2, 1])
        const third = claim([rewardIds[2]])
        assert.deepEqual(
            ack(third, 'ActivityReward').rewards.map(({ itemtype, itemid, itemnum }) => ({
                itemtype,
                itemid,
                itemnum,
            })),
            [{ itemtype: 34, itemid: 40001, itemnum: 1 }],
        )
        assert(f.state().unlockedClothes.includes(40001))
        // The last claim keeps its card until the next normal login (15102).
        assert.deepEqual(states(third), [2, 2, 2])
        assert.deepEqual(
            row(third).rewards.map((r) => r.val),
            [1, 2, 3],
        )
        const saved = structuredClone(f.state().activityLoginDays),
            claims = [...f.state().activities[activityId].claims]
        f.store.close()
        originalClosed = true
        cold = new Store(file)
        const game = new Game(f.protocol, cold, f.tables, { clock: () => f.now() }),
            session = {}
        const entry = f.protocol.byName.get('CSProtoEnterGame')
        const packets = game.dispatch(session, {
            id: entry.id,
            seq: 1,
            payload: f.protocol.encode(entry.req, { open_id: name }),
        })
        assert.equal(parent.eventClosed, '15102#350001')
        assert.equal(row(packets), undefined)
        assert(decode(packets.find((p) => p.id === sync.id)).del_activitys.includes(activityId))
        assert(!packets.some((p) => p.id === 11902))
        assert(
            decode(packets.find((p) => p.id === 11901)).hero_skin_info.some((row) =>
                row.skin_id.includes(skin.clothingid),
            ),
        )
        assert.equal(cold.load(session.id).state.activities[activityId].rewardCardClosed, true)
        assert.deepEqual(cold.load(session.id).state.activityLoginDays, saved)
        assert.deepEqual(cold.load(session.id).state.activities[activityId].claims, claims)
        for (const packet of [...first, ...paid, ...second, ...third, ...packets]) decode(packet)
    } finally {
        f.protocol.encode = encode
        cold?.close()
        if (!originalClosed) f.close()
    }
})
