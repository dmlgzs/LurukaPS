import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { permanentFixture } from './growup-permanent-fixture.js'
import { permanentModel, permanentPayload, permanentUnlockMet } from '../src/growup-permanent.js'
import { upgradePermanent } from '../src/growup-permanent-upgrade.js'
import { sealPermanentInitial } from '../src/growup-initial-perks.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

const ACTIVITY = 60002
const guid = (owner, sequence) => String((BigInt(owner) << 32n) | BigInt(sequence))
function ledger(owner, receipts, levels = {}, upgrades = {}) {
    const endings = {}
    receipts.forEach((receipt, index) => {
        const key = guid(owner, index + 1)
        endings[key] = {
            run_guid: key,
            ending_id: receipt.ending,
            assist_ids: receipt.assists,
            source: 'trial-completion',
            earned_at: 1,
        }
    })
    return {
        version: 2,
        base_levels: Object.fromEntries(Object.keys(levels).map((key) => [key, 0])),
        owner_id: owner,
        unlocked: [...new Set(receipts.flatMap((r) => r.assists))].sort((a, b) => a - b),
        levels,
        endings,
        upgrades,
        migration: { version: 1, done: true, skipped: [] },
    }
}
function paid(types, levels = 1) {
    const upgrades = {}
    for (const type of types)
        for (let from = 0; from < levels; from++)
            upgrades[`t${type}:${from}`] = {
                version: 2,
                type,
                from,
                to: from + 1,
                currency: 1004,
                amount: 50,
                time: 1,
            }
    return upgrades
}
function seed(f, value) {
    f.store.transact(f.session.id, 0, (state) => {
        state.activities ??= {}
        state.activities[ACTIVITY] = { opened: 1, claims: [], sign: { count: 0, time: 0, reward_count: 0 } }
        state.activities[ACTIVITY].growupPermanent = value
    })
}
function upgrade(f, type, key = 'f116:1') {
    let reply
    f.store.transact(f.session.id, 0, (state) => {
        const c = {
            id: f.session.id,
            now: f.game.clock(),
            state,
            requestKey: key,
            pushBefore: () => {},
        }
        const catalog = {
            require: () => ({
                row: { id: ACTIVITY, systemId: ACTIVITY, guideTaskId: 0 },
                entry: state.activities[ACTIVITY],
            }),
            growup: f.system,
            taskDone: () => true,
        }
        reply = upgradePermanent(c, { activity_id: ACTIVITY, type }, catalog)
    })
    return reply
}
const currency = (f) => f.state().player.attr_infos.attrs.find((a) => a.attr_id === 1004)?.attr_val ?? '0'
function patchedSystem(f, mutate) {
    const rows = new Map()
    return {
        config: (id) => f.system.config(id),
        tables: {
            get(name) {
                if (!rows.has(name)) rows.set(name, structuredClone(f.tables.get(name)))
                const list = rows.get(name)
                mutate(name, list)
                return list
            },
        },
    }
}

test('60002 compiles all111 rows into24 groups with the client unlock/effect evidence', () => {
    const f = permanentFixture('permanent-60002-model')
    try {
        const model = permanentModel(f.system, ACTIVITY)
        assert.equal(model.groups.size, 24)
        assert.equal(
            [...model.groups.values()].reduce((n, g) => n + g.rows.size, 0),
            111,
        )
        // 80004#60002#201 skill rows are not tied to a companion.
        assert.equal(model.groups.get(1).assistant, null)
        assert.deepEqual(model.groups.get(1).rows.get(0).unlock, [{ kind: 80004, value: 201 }])
        // 80010#60002#200 -> permanent outer assist.
        assert.equal(model.groups.get(6).assistant, 200)
        // 80010#60002#202 plus the level4 extra ending condition.
        assert.equal(model.groups.get(7).assistant, 202)
        assert.deepEqual(model.groups.get(7).rows.get(3).unlock, [{ kind: 80010, value: 202 }])
        assert.deepEqual(model.groups.get(7).rows.get(4).unlock, [
            { kind: 80010, value: 202 },
            { kind: 80004, value: 205 },
        ])
        // 80003#60002#1 rows name their companion in unlockasst.
        assert.equal(model.groups.get(11).assistant, 206)
        assert.deepEqual(model.groups.get(11).rows.get(0).unlock, [{ kind: 80003, value: 1 }])
        assert.equal(model.groups.get(24).assistant, 245)
        // Effects keep their real domains.
        assert.deepEqual(model.groups.get(1).rows.get(1).attribute, { 201: 5, 202: 5, 203: 5, 204: 5 })
        assert.deepEqual(model.groups.get(1).rows.get(1).runEffects, [])
        assert.deepEqual(model.groups.get(2).rows.get(1).runEffects, [22664])
        assert.deepEqual(model.groups.get(3).rows.get(1).runEffects, [21142])
        assert.deepEqual(
            model.groups
                .get(4)
                .rows.get(1)
                .runEffects.sort((a, b) => a - b),
            [22708, 22715],
        )
        assert.deepEqual(model.groups.get(6).rows.get(1).bond, { 200: 4, 201: 4 })
        const payload = permanentPayload(f.system, {}, ACTIVITY, f.session.id)
        assert.equal(payload.levels.datas.length, 24)
        assert(payload.levels.datas.every((x) => x.level === 0))
        assert.deepEqual(payload.roster.excultivation_assist_chars, [])
    } finally {
        f.store.close()
    }
})

test('60002 rejects unsupported unlock kinds, effect types, duplicate levels and malformed costs', () => {
    const f = permanentFixture('permanent-60002-reject')
    try {
        assert.throws(
            () =>
                permanentModel(
                    patchedSystem(f, (name, rows) => {
                        if (name === 'game_events_cul_excultivation')
                            rows.find((x) => x.id === 92).unlockcondition = '80005#60002#1'
                    }),
                    ACTIVITY,
                ),
            (e) => e.code === ErrorCode.FunctionClosed && /unlock rule/.test(e.message),
        )
        assert.throws(
            () =>
                permanentModel(
                    patchedSystem(f, (name, rows) => {
                        if (name === 'game_events_cul_effect') rows.find((x) => x.Id === 22016).type = 99
                    }),
                    ACTIVITY,
                ),
            (e) => e.code === ErrorCode.FunctionClosed && /effect/.test(e.message),
        )
        assert.throws(
            () =>
                permanentModel(
                    patchedSystem(f, (name, rows) => {
                        if (name === 'game_events_cul_excultivation')
                            rows.push({ ...rows.find((x) => x.id === 92), id: 999999 })
                    }),
                    ACTIVITY,
                ),
            (e) => e.code === ErrorCode.GameConfig && /Ambiguous/.test(e.message),
        )
        assert.throws(
            () =>
                permanentModel(
                    patchedSystem(f, (name, rows) => {
                        if (name === 'game_events_cul_excultivation') rows.find((x) => x.id === 92).cost = '10#0#50'
                    }),
                    ACTIVITY,
                ),
            (e) => e.code === ErrorCode.GameConfig && /cost/.test(e.message),
        )
    } finally {
        f.store.close()
    }
})

test('80003/80004/80010 evaluate against the ending book and permanent roster, never a fake level', () => {
    const book = { unlocked: [200], endings: { a: { ending_id: 201 } } }
    assert.equal(permanentUnlockMet(book, [{ kind: 80003, value: 1 }]), true)
    assert.equal(permanentUnlockMet(book, [{ kind: 80003, value: 2 }]), false)
    assert.equal(permanentUnlockMet(book, [{ kind: 80004, value: 201 }]), true)
    assert.equal(permanentUnlockMet(book, [{ kind: 80004, value: 205 }]), false)
    assert.equal(permanentUnlockMet(book, [{ kind: 80010, value: 200 }]), true)
    assert.equal(permanentUnlockMet(book, [{ kind: 80010, value: 202 }]), false)
    assert.equal(
        permanentUnlockMet(book, [
            { kind: 80010, value: 200 },
            { kind: 80004, value: 205 },
        ]),
        false,
    )
    assert.equal(permanentUnlockMet(book, []), true)
})

test('60002 charges only a row whose real ending/roster condition is met and keeps the payment chain', () => {
    const f = permanentFixture('permanent-60002-upgrade')
    try {
        seed(f, ledger(f.session.id, [{ ending: 201, assists: [200] }]))
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(f.tables, state, [{ itemtype: 10, itemid: 1004, itemnum: 500 }]),
        )
        assert.equal(currency(f), '500')
        // Type1 needs ending201; level0 exists after prepare and costs50.
        assert.deepEqual(upgrade(f, 1), {})
        assert.equal(f.state().activities[ACTIVITY].growupPermanent.levels[1], 1)
        assert.equal(currency(f), '450')
        // Same request key is a receipt replay, not a second charge.
        upgrade(f, 1)
        assert.equal(f.state().activities[ACTIVITY].growupPermanent.levels[1], 1)
        assert.equal(currency(f), '450')
        // Type5 needs ending205, which the ending book does not contain.
        assert.throws(
            () => upgrade(f, 5, 'f116:2'),
            (e) => e.code === ErrorCode.ActivityGrowUpExcultivationCondLimit,
        )
        // Type7 needs assist202 in the permanent roster.
        assert.throws(
            () => upgrade(f, 7, 'f116:3'),
            (e) => e.code === ErrorCode.ActivityGrowUpExcultivationCondLimit,
        )
        // Unknown type is invalid, never a silent success.
        assert.throws(
            () => upgrade(f, 999, 'f116:4'),
            (e) => e.code === ErrorCode.ActivityGrowUpInvalidParam,
        )
    } finally {
        f.store.close()
    }
})

test('60002 level4 extra condition is a real boundary and a second ending opens it', () => {
    const f = permanentFixture('permanent-60002-boundary')
    try {
        seed(
            f,
            ledger(
                f.session.id,
                [
                    { ending: 201, assists: [200] },
                    { ending: 205, assists: [202] },
                ],
                { 7: 3 },
                paid([7], 3),
            ),
        )
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(f.tables, state, [{ itemtype: 10, itemid: 1004, itemnum: 1000 }]),
        )
        // level3 -> 4 needs 80010#202 AND 80004#205, both present.
        upgrade(f, 7, 'f116:5')
        assert.equal(f.state().activities[ACTIVITY].growupPermanent.levels[7], 4)
        // level4 is maximal for type7.
        assert.throws(
            () => upgrade(f, 7, 'f116:6'),
            (e) => e.code === ErrorCode.ActivityGrowUpInvalidParam && /maximal/.test(e.message),
        )
    } finally {
        f.store.close()
    }
})

test('forged 60002 level without its ending condition is rejected as GameConfig', () => {
    const f = permanentFixture('permanent-60002-forged')
    try {
        const forged = ledger(f.session.id, [{ ending: 201, assists: [200] }], { 5: 0 })
        forged.base_levels[5] = 0
        seed(f, forged)
        assert.throws(
            () => {
                const state = f.state()
                const catalog = {
                    require: () => ({
                        row: { id: ACTIVITY, systemId: ACTIVITY, guideTaskId: 0 },
                        entry: state.activities[ACTIVITY],
                    }),
                    growup: f.system,
                    taskDone: () => true,
                }
                upgradePermanent(
                    { id: f.session.id, now: f.game.clock(), state, requestKey: 'f116:7', pushBefore: () => {} },
                    { activity_id: ACTIVITY, type: 5 },
                    catalog,
                )
            },
            (e) => e.code === ErrorCode.GameConfig && /level/.test(e.message),
        )
    } finally {
        f.store.close()
    }
})

test('60002 permanent level and roster survive a real store reopen and resend the same payload', () => {
    const parent = path.resolve(os.tmpdir()),
        dir = fs.mkdtempSync(path.join(parent, 'growup-permanent-60002-')),
        file = path.join(dir, 'state.sqlite')
    let f = permanentFixture('permanent-60002-reopen', file)
    try {
        seed(f, ledger(f.session.id, [{ ending: 201, assists: [200] }]))
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(f.tables, state, [{ itemtype: 10, itemid: 1004, itemnum: 100 }]),
        )
        upgrade(f, 1)
        const owner = f.session.id,
            before = structuredClone(f.state().activities[ACTIVITY].growupPermanent)
        f.store.close()
        f = permanentFixture('permanent-60002-reopen', file, true)
        assert.deepEqual(f.state().activities[ACTIVITY].growupPermanent, before)
        const payload = permanentPayload(f.system, f.state().activities[ACTIVITY], ACTIVITY, owner)
        assert.equal(payload.levels.datas.find((x) => x.type === 1).level, 1)
        assert.deepEqual(payload.roster.excultivation_assist_chars, [200])
        assert.equal(currency(f), '50')
    } finally {
        f.store.close()
        const target = path.resolve(dir)
        assert.equal(path.dirname(target), parent)
        assert(path.basename(target).startsWith('growup-permanent-60002-'))
        fs.rmSync(target, { recursive: true, force: true })
    }
})

test('60002 seals only the current level row and executes 1/10/32/53 through the real growup executor', () => {
    const f = permanentFixture('permanent-60002-seal')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.activities ??= {}
            state.activities[ACTIVITY] = { opened: 1, claims: [], sign: { count: 0, time: 0, reward_count: 0 } }
            state.activities[ACTIVITY].growupPermanent = ledger(
                f.session.id,
                [{ ending: 201, assists: [200, 210] }],
                { 1: 1, 2: 1, 3: 1, 4: 1 },
                paid([1, 2, 3, 4]),
            )
            state.activities[ACTIVITY].growupRuntime = {}
        })
        const entry = f.state().activities[ACTIVITY]
        f.system.ensure(entry, ACTIVITY)
        sealPermanentInitial(f.system, entry, ACTIVITY, f.session.id)
        const seal = entry.growupRuntime.initialPerks,
            g = entry.growup
        assert.deepEqual(seal.attributes, { 201: 5, 202: 5, 203: 5, 204: 5 })
        assert.deepEqual(seal.bonds, {})
        assert.deepEqual(seal.run_effects, [21142, 22664, 22708, 22715])
        // type32 money:1000#0; type53 raises the stamina cap by30.
        assert.equal(entry.growupRuntime.money, 1000)
        assert.equal(g.growup_stamina.max_stamina, f.system.config(ACTIVITY).maxStamina + 30)
        // type10 granted the configured status; it is not a fake empty list.
        assert(g.growup_status.some((x) => x.status_id === 20142))
    } finally {
        f.store.close()
    }
})
