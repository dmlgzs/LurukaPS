import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { recordActiveProgress, ensureActivePeriods } from '../src/daily-active.js'

test('seven-day current sources unlock all seven pages and 10771 grants the 35-target total once', () => {
    const f = petModelFixture('nday-current')
    const { tables, game, session, store, protocol } = f
    const now = game.clock()
    const decode = (packets, name) => {
        const p = protocol.byName.get(name)
        return protocol.decode(p.rsp, packets.find((x) => x.id === p.id).payload)
    }
    try {
        const state = structuredClone(f.state())
        state.tasks = []
        state.taskRecords = [106010, 106013, 106015, 108016, 106019, 206047].map((task_id) => ({
            task_id,
            count: 1,
            time: 1,
        }))
        game.systemUnlocks.prepare(state)
        state.player.basic_info.lv = 30
        state.journey.targets = Object.fromEntries(
            tables.get('journey_task_target').map((x) => [x.id, { claimed: true }]),
        )
        state.petCaptureResults = Object.fromEntries(
            tables
                .get('pet')
                .slice(0, 50)
                .map((x) => [x.id, { pet_id: x.id }]),
        )
        state.home.craftCounts = { 501002: 10, 501003: 10 }
        state.home.worldCollections = Object.fromEntries(
            tables
                .get('home_collection_world')
                .slice(0, 5)
                .map((x) => [
                    x.id,
                    {
                        collect_id: x.id,
                        guid: x.id,
                        build_id: tables.get('home_building_collection').find((b) => b.groupId === x.groupId).id,
                    },
                ]),
        )
        const seed = tables.find('home_seeds', tables.find('common_item', 310975).subId)
        state.home.treePlantProgress = {
            version: 1,
            revision: 1,
            counts: { 310975: { seed_id: seed.id, crop_id: seed.cropID, count: 1 } },
        }
        state.crisisDungeons = {
            version: 1,
            revision: 1,
            records: {
                1: {
                    entry_id: 1,
                    dungeon_id: 1,
                    clear_count: 5,
                    achieved_mask: 0,
                    last_star_mask: 0,
                    score: 0,
                    clearance_time: '1',
                    success_time: 1,
                },
            },
            victories: {},
            claims: {},
        }
        state.entrust = { records: { 8: { entrust_star: 3 }, 15: { entrust_star: 3 } } }
        state.teachingRecords = [201, 202, 203, 204, 205]
        state.kiboDuelRecords = Object.fromEntries([502, 503, 504, 505].map((id) => [id, { id, success_time: '1' }]))
        state.kiboDuelAreas = { 1: { id: 1, lvl: 3 } }
        state.noviceDuelVictory = { version: 1, revision: 3, counts: { '1:2': 3 } }
        state.abyss = { modes: { 1: { levels: { 10003: { passed: true }, 10007: { passed: true } } } } }
        recordActiveProgress(tables, state, 15014, 8, now)
        const first = game.activities.nday(state, now)
        assert.equal(first.total_count, 6)
        assert.equal(first.target_infos.find((x) => x.id === 10201).state, 0)
        ensureActivePeriods(tables, state, now + 8 * 86400)
        const last = game.activities.nday(state, now + 8 * 86400)
        assert.deepEqual(
            last.target_infos.filter((x) => x.state !== 1).map((x) => x.id),
            [],
        )
        assert.equal(last.total_count, 42)
        assert.equal(last.total_infos[0].state, 1)

        // A real stored checkpoint immediately below the threshold. No other
        // source in this account satisfies either of the last two elite goals.
        store.transact(session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
            game.systemUnlocks.prepare(s)
            const completed = tables
                .get('seven_day_target')
                .filter((x) => !x.isTop && !x.condition.startsWith('15014|'))
                .slice(0, 34)
            s.activities[70001] = {
                opened: now - 7 * 86400,
                claims: [],
                sign: { count: 0, time: 0, reward_count: 0 },
                nday_finished: completed.map((x) => x.id),
                nday_progress: Object.fromEntries(completed.map((x) => [x.id, x.param])),
            }
        })
        const total = { reward_type: 1, reward_param: 1 }
        assert.throws(() => f.call('GetNDayReward', total), /not reached/)
        store.transact(session.id, 0, (s) => {
            recordActiveProgress(tables, s, 15014, 2, now)
        })
        const encode = protocol.encode
        const response = protocol.byName.get('CSProtoGetNDayReward').rsp
        const before = structuredClone(f.state().activities[70001])
        protocol.encode = function (type, data, ...args) {
            if (type === response && data.rewards?.some((r) => r.itemid === 10021)) throw Error('nday-encode')
            return encode.call(this, type, data, ...args)
        }
        try {
            assert.throws(() => f.call('GetNDayReward', total), /nday-encode/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(f.state().activities[70001], before)
        const packets = f.call('GetNDayReward', total)
        const sync = decode(packets, 'SCProtoNDayInfoSync')
        assert.equal(sync.total_count, 35)
        assert.equal(sync.total_infos[0].state, 2)
        assert.deepEqual(
            decode(packets, 'CSProtoGetNDayReward')
                .rewards.filter((x) => [1, 9].includes(x.itemtype))
                .map((x) => x.itemid),
            [101008, 10021],
        )
        assert.deepEqual(decode(f.call('GetNDayReward', total), 'CSProtoGetNDayReward').rewards, [])
    } finally {
        store.close()
    }
})
