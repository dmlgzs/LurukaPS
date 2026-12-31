import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { recordActiveProgress, ensureActivePeriods } from '../src/daily-active.js'
import { ErrorCode } from '../src/error-codes.js'
import { journeyModel, journeyValue } from '../src/journey.js'
import { compileCurrentFinishCondition, evaluateCurrentFinishCondition } from '../src/finish-condition-service.js'

test('12046 shares successful species between seven-day, Journey and achievement targets and ignores incomplete receipts', (t) => {
    const f = petModelFixture('nday-varieties-current')
    t.after(() => f.store.close())
    const { tables, game } = f,
        state = structuredClone(f.state()),
        now = game.clock()
    state.tasks = []
    state.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
    state.player.basic_info.lv = 35
    game.systemUnlocks.prepare(state)
    state.activities[70001] = { opened: now - 6 * 86400, claims: [], sign: { count: 0, time: 0, reward_count: 0 } }
    const species = tables
        .get('pet_rank')
        .slice(0, 6)
        .map((r) => r.petId)
    const receipts = Object.fromEntries(species.slice(0, 4).map((pet_id, i) => [i, { pet_id, guid: String(i + 1) }]))
    const ranked = new Set(tables.get('pet_rank').map((r) => r.petId))
    const unranked = tables.get('pet').find((r) => !ranked.has(r.id))
    Object.assign(receipts, {
        zero: { guid: '0', pet_id: species[4] },
        missing: { pet_id: species[5] },
        unranked: { guid: '7', pet_id: unranked.id },
        duplicate: { guid: '8', pet_id: species[1] },
    })
    let scans = 0
    state.petCaptureResults = new Proxy(receipts, {
        ownKeys(rows) {
            scans++
            return Reflect.ownKeys(rows)
        },
    })
    const captures = () =>
        game.activities
            .nday(state, now)
            .target_infos.filter((row) => [10103, 10203, 10303, 10403, 10503, 10603, 10703].includes(row.id))
    assert.deepEqual(
        captures().map((row) => row.progress),
        Array(7).fill(4),
    )
    assert.equal(scans, 1)
    const facts = new Map()
    const targets = journeyModel(tables).byKind.get(12046)
    for (const row of targets) assert.equal(journeyValue(tables, state, row, facts), 4)
    assert.equal(scans, 2)
    const program = compileCurrentFinishCondition(tables, '12046#0#5', { scope: 'achievement' })
    assert.equal(evaluateCurrentFinishCondition(program, { tables, state }).rawValue, 4)
    receipts.zero.guid = '9'
    assert.deepEqual(captures()[0], { id: 10103, progress: 5, state: 1 })
    delete receipts.zero
    assert.deepEqual(captures()[0], { id: 10103, progress: 5, state: 1 }, 'do not revoke prior completion')
})

test('10772 includes claimed page awards in the total and 10771 crosses 35 once on the fifth page', (t) => {
    const f = petModelFixture('nday-claimed-pages')
    t.after(() => f.store.close())
    const { tables, game, store, session, protocol } = f,
        now = game.clock()
    const model = game.activities.ndayModel(game.activities.rows.find((row) => row.type === 70))
    const firstFive = model.targets.filter((x) => x.day <= 5)
    const pending = firstFive.find((x) => x.day === 5 && x.isTop)
    store.transact(session.id, 0, (state) => {
        state.tasks = []
        state.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
        game.systemUnlocks.prepare(state)
        const finished = firstFive.map((x) => x.id)
        state.activities[70001] = {
            opened: now - 4 * 86400,
            claims: [],
            sign: { count: 0, time: 0, reward_count: 0 },
            nday_claims: finished.filter((id) => id !== pending.id),
            nday_finished: finished,
            nday_progress: Object.fromEntries(firstFive.map((x) => [x.id, x.param])),
            nday_totals: [],
        }
    })
    const get = (type, value) => f.call('GetNDayReward', { reward_type: type, reward_param: value })
    const read = (packets, id) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const ready = read(f.call('EnterGame', { open_id: f.name }, {}), 10772)
    assert.equal(ready.total_count, 35)
    assert.equal(ready.target_infos.find((x) => x.id === pending.id).state, 1)
    assert.equal(ready.total_infos[0].state, 1)
    const claim = get(0, 5)
    const snapshot = read(claim, 10772)
    assert.equal(snapshot.total_count, 35)
    assert.equal(snapshot.total_infos[0].state, 1)
    assert.equal(snapshot.target_infos.filter((row) => row.state === 2).length, 35)
    assert.equal(read(get(0, 5), 10772).total_count, 35)
    const total = get(1, 1)
    assert.deepEqual(
        read(total, 10771).rewards.map((r) => r.itemid),
        [101008, 10021],
    )
    assert.deepEqual(read(get(1, 1), 10771).rewards, [])
    assert.equal(read(f.call('EnterGame', { open_id: f.name }, {}), 10772).total_count, 35)
})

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
                .get('pet_rank')
                .slice(0, 50)
                .map((x, index) => [x.petId, { pet_id: x.petId, guid: String(index + 1) }]),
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
        const ordinary = new Set(
            tables
                .get('seven_day_target')
                .filter((x) => !x.isTop)
                .map((x) => x.id),
        )
        const doneOrdinary = (snapshot) =>
            snapshot.target_infos.filter((x) => ordinary.has(x.id) && x.state === 1).length
        assert.equal(doneOrdinary(first), 6)
        assert.equal(first.total_count, 7)
        assert.equal(first.target_infos.find((x) => x.id === 10201).state, 0)
        ensureActivePeriods(tables, state, now + 8 * 86400)
        const last = game.activities.nday(state, now + 8 * 86400)
        assert.deepEqual(
            last.target_infos.filter((x) => x.state !== 1).map((x) => x.id),
            [],
        )
        assert.equal(doneOrdinary(last), 42)
        assert.equal(last.total_count, 49)
        assert.equal(last.total_infos[0].state, 1)

        // The current store maps the click to a day before sending 10771.
        const claimDay = (day) => f.call('GetNDayReward', { reward_type: 0, reward_param: day })
        assert.throws(() => claimDay(1), { code: ErrorCode.ActivityNotOpen })
        store.transact(session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
            game.systemUnlocks.prepare(s)
            s.activities[70001] = {
                opened: now,
                claims: [],
                sign: { count: 0, time: 0, reward_count: 0 },
                nday_finished: [10102, 10103, 10104, 10105, 10106, 10107],
            }
        })
        assert.throws(() => claimDay(10102), { code: ErrorCode.ActivityRewardParamError })
        assert.throws(() => claimDay(2), { code: ErrorCode.ActivityEntryTimeLimit })
        let reads = 0
        const nday = game.activities.nday
        game.activities.nday = function (...args) {
            reads++
            return nday.apply(this, args)
        }
        const day = claimDay(1)
        game.activities.nday = nday
        assert.equal(reads, 1)
        assert.deepEqual(
            day.filter((p) => [10400, 10772, 10771].includes(p.id)).map((p) => p.id),
            [10772, 10771],
        )
        const daily = decode(day, 'SCProtoNDayInfoSync')
        assert.equal(daily.total_count, 7)
        assert.equal(daily.target_infos.filter((x) => x.state === 2).length, 7)
        assert(decode(day, 'CSProtoGetNDayReward').rewards.some((x) => x.itemid === 501000))
        assert.deepEqual(decode(claimDay(1), 'CSProtoGetNDayReward').rewards, [])
        // Independent checkpoint immediately below the cumulative threshold.
        store.transact(session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
            game.systemUnlocks.prepare(s)
            const completed = tables
                .get('seven_day_target')
                .filter((x) => !x.isTop && !x.condition.startsWith('15014|'))
                // Leave a sibling unfinished on each page when 15014|2 crosses the threshold.
                .filter((x) => ![10107, 10207, 10307, 10707].includes(x.id))
            assert.equal(completed.length, 34)
            s.activities[70001] = {
                opened: now - 7 * 86400,
                claims: [],
                sign: { count: 0, time: 0, reward_count: 0 },
                nday_finished: completed.map((x) => x.id),
                nday_progress: Object.fromEntries(completed.map((x) => [x.id, x.param])),
            }
        })
        const total = { reward_type: 1, reward_param: 1 }
        assert.throws(() => f.call('GetNDayReward', total), { code: ErrorCode.ActivityRewardStateError })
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
        assert(!f.state().player.heros_info.heros.some((h) => h.conf_id === 101008))
        const packets = f.call('GetNDayReward', total)
        assert.equal(
            packets.filter(
                (p) =>
                    p.id === 5008 &&
                    protocol
                        .decode(protocol.byId.get(5008).rsp, p.payload)
                        .heros_info?.heros?.some((h) => h.conf_id === 101008),
            ).length,
            1,
        )
        const owner = f.state().player.heros_info.heros.find((h) => h.conf_id === 101008).guid
        const vitals = f.state().player.heros_info.battle_infos.find((h) => h.hero_id === owner)
        assert(vitals.hp > 0)
        const contains = (id, match) =>
            packets.findIndex((p) => p.id === id && match(protocol.decode(protocol.byId.get(id).rsp, p.payload)))
        const profile = contains(5008, (d) =>
            d.heros_info?.heros?.some((h) => h.guid === owner && h.conf_id === 101008),
        )
        const attrs = contains(10006, (d) => d.heros.some((h) => h.hero_guid === owner))
        const life = contains(10009, (d) => d.infos.some((h) => h.uuid === owner && h.hp === vitals.hp))
        const ack = packets.findIndex((p) => p.id === 10771)
        assert(profile >= 0 && profile < attrs && attrs < life && life < ack)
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
