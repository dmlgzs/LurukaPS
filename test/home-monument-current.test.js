import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementCatalogue, achievementPoints } from '../src/achievements.js'
import { captureState } from '../src/capture-import.js'
import { readCapture } from '../src/capture-file.js'
import { configuration } from '../src/config.js'
import { ErrorCode } from '../src/error-codes.js'
import { Game } from '../src/game.js'
import { addHomeBuildings, ensureHome } from '../src/home.js'
import { monumentLevelValue } from '../src/home-monument.js'
import { monumentLevels } from '../src/home-monument-levels.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { officialCapture } from './helpers/official-capture.js'
import { petModelFixture } from './pet-model-fixture.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    monuments = monumentLevels(tables),
    skip = monuments ? false : 'the loaded tables have no monuments',
    now = 1800000000
const GIFT = 708034

function harness(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monument-'))
    const store = new Store(path.join(dir, 'player.sqlite')),
        game = new Game(protocol, store, tables, { clock: () => now })
    let session = {},
        seq = 1
    t.after(() => {
        store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    const f = {
        read: (packets, id) =>
            packets.filter((p) => p.id === id).map((p) => protocol.decode(protocol.byId.get(id).rsp, p.payload)),
        call(name, request = {}) {
            const entry = protocol.byName.get('CSProto' + name)
            return (f.packets = game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
            }))
        },
        login() {
            session = {}
            return f.call('EnterGame', { open_id: 'monument' })
        },
        tick: () => game.tick(session.id, session) ?? [],
        state: () => store.load(session.id).state,
        edit: (fn) => store.transact(session.id, 0, fn),
        claim: (u32) =>
            f.read(
                f.call('GetAchievementPointReward', { u32 }),
                protocol.byName.get('CSProtoGetAchievementPointReward').id,
            )[0],
        gifts: () =>
            f
                .state()
                .player.sbag_infos.items.filter((row) => row.itemid === GIFT)
                .reduce((n, row) => n + row.itemnum, 0),
        // Finish achievements until each trophy rank of a group holds `count`.
        finish(group, counts) {
            const model = achievementCatalogue(tables),
                parents = new Map(model.groups.map((row) => [row.id, row.achiGroupId]))
            f.edit((s) => {
                const entries = { ...s.achievements?.entries }
                for (const [rank, count] of counts) {
                    const rows = model.rows.filter(
                        (row) =>
                            parents.get(row.groupId) === group &&
                            row.achiLevel === rank &&
                            model.rules.get(row.id).supported,
                    )
                    for (const row of rows.slice(0, count))
                        entries[row.id] = { value: row.param, finishTime: 1, claimed: false }
                }
                s.achievements = { lastAwardPoint: 0, ...s.achievements, entries }
            })
        },
    }
    f.login()
    f.edit((s) => ensureHome(tables, s))
    return f
}

test(
    'tables without monuments keep the upgrade closed and owe no bonus',
    { skip: monuments ? 'has monuments' : false },
    (t) => {
        const f = harness(t)
        f.edit((s) => (s.achievements = { ...s.achievements, lastAwardPoint: 100 }))
        f.tick()
        assert.equal(f.state().achievementBonusAwards, undefined)
        const { guid } = f.state().home.builds[0]
        assert.throws(() => f.call('HomeBuildAchievementUpgrade', { guid }), { code: ErrorCode.BuildTypeNotMatch })
    },
)

test('a claimed point tier pays its bonus gift, and an older claim is repaid once', { skip }, (t) => {
    const f = harness(t)
    f.finish(1, [
        [1, 42],
        [2, 14],
        [3, 3],
    ])
    f.finish(5, [[1, 20]])
    assert.ok(achievementPoints(tables, f.state()) >= 100)
    const reply = f.claim(1)
    assert.ok(reply.rewards.some((row) => row.itemid === GIFT))
    assert.equal(f.gifts(), 1)
    f.tick()
    assert.equal(f.gifts(), 1)
    f.call('UseItem', { itemid: GIFT, num: 1 })
    for (const id of monuments.keys())
        assert.equal(f.state().home.inventory.find((row) => row.build_id === id).total_num, 1)
    f.tick()
    assert.equal(f.gifts(), 0)

    const old = harness(t)
    old.edit((s) => (s.achievements = { entries: {}, ...s.achievements, lastAwardPoint: 200 }))
    old.tick()
    old.tick()
    assert.deepEqual([old.gifts(), old.state().achievementBonusAwards], [1, [1]])

    const opened = harness(t)
    opened.edit((s) => {
        addHomeBuildings(tables, s, 150003, 1)
        s.achievements = { entries: {}, ...s.achievements, lastAwardPoint: 100 }
    })
    opened.tick()
    assert.deepEqual([opened.gifts(), opened.state().achievementBonusAwards], [0, [1]])
})

test('each level needs the trophies of its own group and survives storage', { skip }, (t) => {
    const f = harness(t)
    f.edit((s) => {
        addHomeBuildings(tables, s, 150001, 1)
        s.home.inventory = s.home.inventory.map((row) => (row.build_id === 150001 ? { ...row, used_num: 1 } : row))
        s.home.builds = [
            ...s.home.builds,
            {
                guid: 900,
                build_id: 150001,
                build_type: 61,
                build_level: 1,
                status: 1,
                locate: { block_id: 101, anchor: 1, direction: 0 },
            },
        ]
        s.home.nextBuildGuid = 901
    })
    const upgrade = () => f.call('HomeBuildAchievementUpgrade', { guid: 900 })
    f.finish(2, [
        [1, 23],
        [2, 40],
        [3, 23],
    ])
    f.finish(1, [
        [1, 10],
        [2, 2],
    ])
    assert.throws(upgrade, { code: ErrorCode.AchievementCantReward })
    f.finish(1, [[3, 1]])
    const packets = upgrade()
    const sync = packets.findIndex((p) => p.id === 6102),
        reply = packets.findIndex((p) => p.id === 6196)
    assert.ok(sync >= 0 && sync < reply)
    const build = f
        .read(packets, 6102)
        .at(-1)
        .home_builds.find((row) => row.guid === 900)
    assert.equal(build.build_level, 2)
    assert.deepEqual(f.read(packets, 6196), [{ guid: 900, level: 2 }])
    assert.throws(upgrade, { code: ErrorCode.AchievementCantReward })
    f.finish(1, [
        [1, 20],
        [2, 4],
        [3, 2],
    ])
    upgrade()
    assert.throws(upgrade, { code: ErrorCode.HomeBuildStatusLimit })

    f.call('BuildUnlocate', { guid: 900 })
    const state = f.state()
    assert.equal(state.home.storedBuilds.find((row) => row.guid === 900).build_level, 3)
    assert.equal(monumentLevelValue(tables, state, [16095, 3, 5]), 1)
})

test('five silver monuments finish their achievement even when stored', { skip }, (t) => {
    const f = harness(t)
    const model = achievementCatalogue(tables)
    assert.deepEqual([model.rules.get(2010013).supported, model.rules.get(2010014).supported], [true, true])
    f.edit((s) => {
        for (const id of monuments.keys()) addHomeBuildings(tables, s, id, 1)
        s.home.storedBuilds = [...monuments.keys()].map((build_id, i) => ({
            guid: 900 + i,
            build_id,
            build_type: 61,
            build_level: i ? 2 : 3,
            status: 1,
        }))
        s.home.nextBuildGuid = 910
    })
    f.login()
    const entries = f.state().achievements.entries
    assert.ok(entries[2010013].finishTime > 0)
    assert.deepEqual([entries[2010014].value, entries[2010014].finishTime], [1, 0])
})

test('the first point tier pays exactly its configured reward columns', (t) => {
    const f = harness(t)
    for (const group of [1, 2, 3, 4, 5])
        f.finish(group, [
            [1, 5],
            [2, 5],
            [3, 3],
        ])
    assert.ok(achievementPoints(tables, f.state()) >= 100)
    const [row] = tables.get('achievement_award').toSorted((a, b) => a.achiPoint - b.achiPoint),
        expected = [row.reward, row.rewardPlus].filter(Boolean).join('|').split('|')
    assert.deepEqual(
        f.claim(row.id).rewards.map((item) => [item.itemtype, item.itemid, item.itemnum].join('#')),
        expected,
    )
    assert.deepEqual(f.claim(row.id).rewards ?? [], [])
    assert.deepEqual(f.state().achievementBonusAwards, row.rewardPlus ? [row.id] : undefined)
})

test('a capture import keeps the level of a stored monument', { skip }, (t) => {
    const f = petModelFixture('monument-copy')
    t.after(() => f.store.close())
    const { game, tables, protocol } = f
    const frames = f.call('EnterGame', { open_id: 'monument-original' }, {})
    // The import reads the first complete home message.
    const at = frames.findIndex((p) => p.id === 6102),
        home = protocol.decode(protocol.byId.get(6102).rsp, frames[at].payload)
    const row = { build_id: 150002, total_num: 1, used_num: 0, level_counts: [{ level: 3, count: 1 }] }
    frames[at] = game.packet(6102, { ...home, builds: [...home.builds, row] })
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    const { state } = captureState({ tables, game, capture, openId: 'monument-copy', now: game.clock() })
    const stored = state.home.storedBuilds.filter((build) => build.build_id === 150002)
    assert.deepEqual(
        stored.map((build) => [build.build_type, build.build_level]),
        [[61, 3]],
    )
})
