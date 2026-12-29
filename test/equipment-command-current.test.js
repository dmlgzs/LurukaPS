import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ornamentFixture } from './helpers/ornament-fixture.js'
import { CombatLayout } from '../src/combat-layout.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { nextOrnamentLevel } from '../src/ornament-upgrade.js'
import { grantRewards } from '../src/rewards.js'
import { syncCurrencyMirrors } from '../src/currency.js'
import { ErrorCode } from '../src/error-codes.js'

function funded(name, filename = ':memory:') {
    const f = ornamentFixture(name, { layoutVersion: 5, filename }),
        now = f.game.clock(),
        item = f.state().ornaments[0],
        costs = []
    f.game.clock = () => now
    f.game.arenaClockMs = () => now * 1000
    for (let lv = 0; lv < 12; lv++)
        costs.push(
            ...nextOrnamentLevel(f.tables, { ...item, lv }).costs.map((row) => ({ ...row, itemnum: row.itemnum * 3 })),
        )
    f.store.transact(f.session.id, 0, (state) => grantRewards(f.tables, state, costs))
    return { ...f, item, now }
}
function replica(f) {
    const state = f.state(),
        store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(f.protocol, store, f.tables, { clock: () => f.now, arenaClockMs: () => f.now * 1000 }),
        id = store.login(f.session.openId, () => structuredClone(state)).id,
        session = { id, openId: f.session.openId, token: 'oracle-session', entered: true }
    const entry = f.protocol.byName.get('CSProtoUpgradeOrnament'),
        policy = game.transactionPolicies.get(entry.id)
    game.transactionPolicies.set(entry.id, { ...policy, kernel: undefined })
    let seq = 1
    return {
        store,
        game,
        session,
        state: () => store.load(id).state,
        call(name, value) {
            const e = f.protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: e.id, seq: seq++, payload: f.protocol.encode(e.req, value) })
        },
    }
}
function business(state) {
    return {
        player: state.player,
        ornaments: state.ornaments,
        tasks: state.tasks,
        taskEvents: state.taskEvents,
        achievements: state.achievements,
        dailyActive: state.dailyActive,
        enhancement: state.ornamentEnhanceProgress,
        spending: state.resourceSpendingProgress,
        journey:
            state.journey &&
            Object.fromEntries(Object.entries(state.journey).filter(([key]) => key !== 'observedSources')),
    }
}

test('6021 limits both ordinary and cached upgrade work to the wearer and its linked pet', async (t) => {
    const f = funded('equipment-actor-scope')
    t.after(() => f.store.close())
    f.store.transact(f.session.id, 0, (s) =>
        grantRewards(f.tables, s, [
            { itemtype: 1, itemid: 107002, itemnum: 1 },
            { itemtype: 1, itemid: 101010, itemnum: 1 },
            { itemtype: 5, itemid: 500001, itemnum: 1 },
        ]),
    )
    const hero = f.state().player.heros_info.heros[0],
        pet = f.state().pets[0]
    await f.call('WearPet', { hero_guid: hero.guid, pet_guid: pet.guid })
    const other = replica(f)
    t.after(() => other.store.close())
    const observe = (server) => {
        const build = server.game.packet
        const actors = []
        server.game.packet = function (name, data, ...args) {
            if (name === 'CSProtoHeroAttrInfoSync') actors.push(...data.heros.map((h) => h.hero_guid))
            return build.call(this, name, data, ...args)
        }
        return async () => {
            actors.length = 0
            const packets = await server.call('UpgradeOrnament', { u32: f.item.guid })
            assert(packets.some((p) => p.id === 6021))
            return [...actors]
        }
    }
    const ordinary = observe(other),
        cached = observe(f)
    assert.deepEqual(await ordinary(), [])
    assert.deepEqual(await cached(), [])
    const wear = (server) => server.call('MoveOrnament', { hero_id: hero.guid, ornament_guid: f.item.guid })
    await wear(f)
    await wear(other)
    assert.deepEqual(await ordinary(), [hero.guid, pet.guid])
    assert.deepEqual(await cached(), [hero.guid, pet.guid])
    assert.deepEqual(business(f.state()), business(other.state()))
})

test('real enhancement uses the row kernel and matches legacy costs, progression and vitals for unworn and worn gear', async () => {
    const f = funded('equipment-kernel-parity'),
        old = replica(f)
    try {
        for (const worn of [false, true]) {
            if (worn) {
                const hero = f.state().player.heros_info.heros[0]
                await f.call('MoveOrnament', { hero_id: hero.guid, ornament_guid: f.item.guid })
                await old.call('MoveOrnament', { hero_id: hero.guid, ornament_guid: f.item.guid })
            }
            for (let i = 0; i < 3; i++) {
                await f.call('UpgradeOrnament', { u32: f.item.guid })
                await old.call('UpgradeOrnament', { u32: f.item.guid })
                assert.deepEqual(business(f.state()), business(old.state()), `worn=${worn}, step=${i}`)
                if (i > 0) {
                    const stats = f.session.lastRequestWorkStats
                    assert.equal(stats.path, 'equipment', 'the test must exercise the actual new execution route')
                    assert.equal(stats.heroes, worn ? 1 : 0)
                    if (!worn) assert.equal(stats.pets, 0)
                    assert(stats.observers.journey === undefined || stats.observers.journey < 20)
                    assert(stats.observers.achievements === undefined || stats.observers.achievements < 20)
                }
            }
        }
        assert.equal(f.game.equipmentCommand.unresolved.length, 0)
    } finally {
        f.store.close()
        old.store.close()
    }
})

test('new enhancement rolls back costs, condition rows, actor state and both projection caches on codec or SQL failure', async () => {
    const f = funded('equipment-kernel-rollback')
    try {
        await f.call('UpgradeOrnament', { u32: f.item.guid })
        await f.call('UpgradeOrnament', { u32: f.item.guid })
        assert.equal(f.session.lastRequestWorkStats.path, 'equipment')
        const before = business(f.state()),
            sent = f.session.syncCache,
            projections = f.session.requestProjections,
            observation = f.session.requestObservation,
            entry = f.protocol.byName.get('CSProtoUpgradeOrnament'),
            encode = f.protocol.encode
        f.protocol.encode = function (name, ...args) {
            if (name === entry.rsp) throw Error('equipment-codec-rejected')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => f.call('UpgradeOrnament', { u32: f.item.guid }), /equipment-codec-rejected/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(business(f.state()), before)
        assert.equal(f.session.syncCache, sent)
        assert.equal(f.session.requestProjections, projections)
        assert.equal(f.session.requestObservation, observation)
        f.store.db.exec(
            `CREATE TRIGGER reject_equipment_commit BEFORE INSERT ON request_log WHEN NEW.message_id=${entry.id} BEGIN SELECT RAISE(ABORT,'equipment-sql-rejected'); END`,
        )
        assert.throws(() => f.call('UpgradeOrnament', { u32: f.item.guid }), /equipment-sql-rejected/)
        assert.deepEqual(business(f.state()), before)
        assert.equal(f.session.syncCache, sent)
        assert.equal(f.session.requestProjections, projections)
        f.store.db.exec('DROP TRIGGER reject_equipment_commit')
        await f.call('UpgradeOrnament', { u32: f.item.guid })
        assert.equal(f.state().ornaments[0].lv, 3)
    } finally {
        f.store.close()
    }
})

test('late currency shortage in the active row route does not consume already selected material stacks', async () => {
    const f = funded('equipment-kernel-late-cost')
    try {
        const gold = [0, 1]
            .flatMap((lv) => nextOrnamentLevel(f.tables, { ...f.item, lv }).costs)
            .filter((row) => row.itemtype === 10 && row.itemid === 2)
            .reduce((sum, row) => sum + row.itemnum, 0)
        assert(gold > 0)
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.gold = gold
            syncCurrencyMirrors(state.player)
        })
        await f.call('UpgradeOrnament', { u32: f.item.guid })
        await f.call('UpgradeOrnament', { u32: f.item.guid })
        assert.equal(f.session.lastRequestWorkStats.path, 'equipment')
        const before = business(f.state()),
            cache = f.session.requestProjections
        assert.throws(
            () => f.call('UpgradeOrnament', { u32: f.item.guid }),
            (error) => error.code === ErrorCode.ItemNotEnough,
        )
        assert.deepEqual(business(f.state()), before)
        assert.equal(f.session.requestProjections, cache)
    } finally {
        f.store.close()
    }
})

test('a file-backed live owner keeps consecutive enhancements in the kernel and preserves synchronous commit policy', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-equipment-owner-')),
        f = funded('equipment-kernel-live-owner', path.join(directory, 'test.sqlite'))
    try {
        f.store.setOnline(f.session.id, true, f.session.token)
        for (let i = 0; i < 4; i++) {
            const packets = f.call('UpgradeOrnament', { u32: f.item.guid })
            assert(Array.isArray(packets), 'the registered synchronous policy reaches the prepared repository')
            if (i > 0) assert.equal(f.session.lastRequestWorkStats.path, 'equipment')
            assert.equal(f.session.requestObservation.token, f.store.readCacheToken(f.session.id))
        }
        assert.equal(f.state().ornaments[0].lv, 4)
        assert(!f.store.waitingForCommit(f.session.id))
    } finally {
        await f.store.closeAsync()
        assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()))
        assert(path.basename(directory).startsWith('lurukaps-equipment-owner-'))
        for (const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, name))
        fs.rmdirSync(directory)
    }
})

test('consecutive enhancements continue from the committed state instead of decoding the save again', async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-equipment-state-')),
        f = funded('equipment-kernel-state', path.join(directory, 'test.sqlite')),
        entry = f.protocol.byName.get('CSProtoUpgradeOrnament'),
        decoded = t.mock.method(CombatLayout.prototype, 'restore')
    let seq = 100
    const upgrade = () =>
        f.game.dispatch(
            f.session,
            { id: entry.id, seq: seq++, payload: f.protocol.encode(entry.req, { u32: f.item.guid }) },
            () => true,
        )
    // Each kept state is compared with a full decode of the committed rows.
    Store.verifyAccepted = true
    t.after(async () => {
        Store.verifyAccepted = false
        await f.store.closeAsync()
        fs.rmSync(directory, { recursive: true, force: true })
    })
    f.store.setOnline(f.session.id, true, f.session.token)
    for (let i = 0; i < 3; i++) await upgrade()
    assert.equal(f.session.lastRequestWorkStats.path, 'equipment')
    Store.verifyAccepted = false
    decoded.mock.resetCalls()
    for (let i = 0; i < 2; i++) await upgrade()
    assert.equal(decoded.mock.callCount(), 0)
    Store.verifyAccepted = true

    // A failed commit keeps the last committed state, not the rejected one.
    f.store.db.exec(
        `CREATE TRIGGER reject_enhancement BEFORE INSERT ON request_log WHEN NEW.message_id=${entry.id} BEGIN SELECT RAISE(ABORT,'enhancement-rejected'); END`,
    )
    await assert.rejects(async () => upgrade(), /enhancement-rejected/)
    f.store.db.exec('DROP TRIGGER reject_enhancement')
    assert.equal(f.state().ornaments[0].lv, 5)
    await upgrade()
    // Another request in between, then a new connection.
    await f.call('GamePause', { operate: true, game_time: '1' })
    await upgrade()
    assert.equal(f.state().ornaments[0].lv, 7)
    const committed = business(f.state())
    f.store.setOnline(f.session.id, false)
    assert.deepEqual(business(f.state()), committed)
})

test('enhancing worn gear before any fight does not store an empty combat record', async () => {
    const f = funded('equipment-kernel-no-combat')
    try {
        const hero = f.state().player.heros_info.heros[0]
        await f.call('MoveOrnament', { hero_id: hero.guid, ornament_guid: f.item.guid })
        f.store.transact(f.session.id, 0, (state) => void delete state.combat)
        for (let i = 0; i < 2; i++) await f.call('UpgradeOrnament', { u32: f.item.guid })
        assert.equal(f.session.lastRequestWorkStats.path, 'equipment')
        assert.equal(f.session.lastRequestWorkStats.heroes, 1)
        assert.equal(Object.hasOwn(f.state(), 'combat'), false)
    } finally {
        f.store.close()
    }
})
