import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { teachingGroupSize, teachingGroupCompleted } from '../src/teaching-completion.js'
import { parseRewards } from '../src/rewards.js'
import { savedRow } from './helpers/committed-player.js'

test('current9515 claims all training groups from typed completion, deduplicates gender courses and preserves atomic retry receipts', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'training-star-reward-')),
        file = path.join(dir, 'private.sqlite'),
        log = path.join(dir, 'reward-source.jsonl'),
        priorLog = process.env.LURUKAPS_REWARD_SOURCE_LOG,
        account = 'training-star-reward'
    let store,
        game,
        session = {},
        seq = 1,
        now = 1800000000
    process.env.LURUKAPS_REWARD_SOURCE_LOG = log
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => now })
        },
        call = (ids) => {
            const e = protocol.byName.get('CSProtoEntrustStarReward')
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: protocol.encode(e.req, { reward_id_list: ids }),
            })
        },
        login = () => {
            const e = protocol.byName.get('CSProtoEnterGame')
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: protocol.encode(e.req, { open_id: account }),
            })
        },
        state = () => store.load(session.id).state,
        disk = () => savedRow(store, session.id),
        wallet = () => BigInt(state().player.basic_info.diamond),
        reward = (id) => tables.find('dungeon_entrust_reward', id),
        value = (id) =>
            parseRewards(reward(id).reward).reduce((sum, row) => {
                assert.equal(row.itemtype, 10)
                assert.equal(row.itemid, 1)
                return sum + BigInt(row.itemnum)
            }, 0n),
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)
    try {
        build()
        login()
        assert.deepEqual(
            [1, 2, 3].map((group) => teachingGroupSize(tables, group)),
            [5, 23, 4],
        )
        assert.equal(tables.get('dungeon_entrust_reward').filter((row) => row.dungeonEntrustType === 3).length, 32)
        store.transact(session.id, 0, (s) => {
            // Trusted retained course-completion checkpoint: not a replay of
            // the lessons or a claim that hand-filled values prove gameplay.
            s.tasks = []
            s.teachingRecords = [201, 306, 321, 306]
            s.kiboDuelRecords = Object.fromEntries(
                [502, 503, 504, 505].map((id) => [id, { id, star: 0, success_time: '1790000000' }]),
            )
        })
        assert.deepEqual(
            [1, 2, 3].map((group) => teachingGroupCompleted(tables, state(), group)),
            [1, 1, 4],
        )
        const unrelated = structuredClone(state())
        unrelated.entrust = { records: { legacy: { group_id: 2, entrust_star: 999 } } }
        assert.equal(
            teachingGroupCompleted(tables, unrelated, 2),
            1,
            'old area star totals cannot substitute for teaching completion',
        )
        const before = state(),
            saved = disk(),
            initial = wallet()
        assert.throws(() => call([3201, 3202]), { code: ErrorCode.EntrustStarNotReached })
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const encode = protocol.encode,
            sync = protocol.byName.get('CSProtoEntrustStarRewardSync'),
            cache = session.syncCache,
            cacheImage = structuredClone(cache)
        protocol.encode = function (type, data) {
            if (type === sync.rsp) throw Error('training-star-sync-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => call([3201, 3201]), /training-star-sync-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        assert.strictEqual(session.syncCache, cache)
        assert.deepEqual(session.syncCache, cacheImage)
        const packets = call([3201, 3201]),
            index = packets.findIndex((p) => p.id === 9517),
            ack = packets.findIndex((p) => p.id === 9515)
        assert(index >= 0 && index < ack)
        assert(decode(packets[index]).data.some((row) => row.reward_id === 3201))
        assert.equal(wallet(), initial + value(3201))
        const balances = packets.filter((p) => p.id === 5008).map(decode)
        assert.equal(balances.length, 1)
        assert.equal(BigInt(balances[0].basic_info.diamond), wallet())
        assert(!balances[0].heros_info && !balances[0].group_mgrs?.length)
        const sources = JSON.parse(fs.readFileSync(path.join(cfg.base, 'configs/reward-sources.json'), 'utf8')),
            source = sources.entrustStarReward,
            response = decode(packets[ack])
        if (Number.isInteger(source) && source > 0 && tables.find('reason_itemnum_change', source))
            assert.equal(response.src, source)
        else {
            assert.equal(response.src, undefined)
            assert(
                fs
                    .readFileSync(log, 'utf8')
                    .trim()
                    .split(/\r?\n/)
                    .map((line) => JSON.parse(line))
                    .some((row) => row.operation === 'entrustStarReward' && row.fallback === 'omit_src'),
            )
        }
        const original = structuredClone(state().entrust.starRewards[3201])
        now += 10
        call([3201, 3301])
        assert.equal(wallet(), initial + value(3201) + value(3301))
        assert.deepEqual(state().entrust.starRewards[3201], original, 'retry does not change a prior claim timestamp')
        call([3301, 3302, 3303, 3304])
        call([3101])
        const paid = [3201, 3301, 3302, 3303, 3304, 3101],
            expected = initial + paid.reduce((sum, id) => sum + value(id), 0n),
            receipts = structuredClone(state().entrust.starRewards)
        assert.equal(wallet(), expected)
        assert(!receipts[3202], 'both gender variants count once; next hero milestone remains unavailable')
        assert.equal(Object.keys(receipts).length, paid.length)
        store.close()
        store = null
        session = {}
        build()
        const reloaded = login(),
            snapshot = decode(reloaded.find((p) => p.id === 9517))
        assert.deepEqual(
            snapshot.data.map((row) => row.reward_id).sort((a, b) => a - b),
            paid.sort((a, b) => a - b),
        )
        assert.deepEqual(state().entrust.starRewards, receipts)
        const repeated = call(paid)
        assert.deepEqual(decode(repeated.find((p) => p.id === 9515)).rewards, [])
        assert.equal(wallet(), expected)
        assert.deepEqual(state().entrust.starRewards, receipts)
        assert.deepEqual(JSON.parse(disk().state).entrust.starRewards, receipts)
        const lessons = tables
            .get('train_task')
            .filter((row) => row.groupType === 2)
            .map((row) => row.taskid)
        assert(lessons.includes(326))
        store.transact(session.id, 0, (s) => {
            s.teachingRecords = lessons.filter((id) => id !== 326)
        })
        assert.throws(() => call([3223]), { code: ErrorCode.EntrustStarNotReached })
        store.transact(session.id, 0, (s) => {
            s.teachingRecords = lessons
        })
        const last = call([3223])
        assert.deepEqual(
            decode(last.find((p) => p.id === 9517)).data.map((r) => r.reward_id),
            [3223],
        )
        assert.equal(wallet(), expected + value(3223))
        const duplicate = call([3223])
        assert.deepEqual(decode(duplicate.find((p) => p.id === 9515)).rewards, [])
        assert(!duplicate.some((p) => p.id === 5008))
        assert.equal(wallet(), expected + value(3223))
    } finally {
        store?.close()
        if (priorLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = priorLog
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
