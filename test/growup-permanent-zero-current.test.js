import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cult-archive-fixture.js'
import { commitPermanentEnding, permanentModel } from '../src/growup-permanent.js'
import { ErrorCode } from '../src/error-codes.js'

function earned(f, assistants = []) {
    f.store.transact(f.session.id, 0, (s) => {
        const g = s.activities[60001].growup
        for (const assist_char_id of assistants)
            if (!g.assist_chars.some((a) => a.assist_char_id === assist_char_id))
                g.assist_chars.push({ assist_char_id, bond: 0, is_bond_train: false })
    })
    f.complete()
    f.store.transact(f.session.id, 0, (state) => {
        // Trusted final-examination checkpoint; use the existing real finish
        // witness rather than fabricating an unlocked roster or replaying3 trials.
        const catalog = f.game.activities,
            entry = state.activities[60001],
            g = catalog.growup.ensure(entry, 60001),
            trial = catalog.tables.get('game_events_cul_trial').find((r) => r.trialId === 301 && r.systemId === 60001),
            completed = catalog.growup.finish(g, 60001, trial)
        commitPermanentEnding(
            { id: f.session.id, now: f.game.clock(), state, tables: f.tables, pushBefore: () => {} },
            catalog,
            catalog.rows.find((r) => r.id === 60001),
            entry,
            completed,
            'trial-completion',
        )
        const attrs = state.player.attr_infos.attrs,
            currency = attrs.find((a) => a.attr_id === 1002)
        if (currency) currency.attr_val = '20'
        else attrs.push({ attr_id: 1002, attr_val: '20' })
    })
}
const entry = (f) => f.state().activities[60001],
    money = (f) => f.state().player.attr_infos.attrs.find((a) => a.attr_id === 1002).attr_val,
    upgrade = (f, seq, type = 1) => {
        const p = f.protocol.byId.get(10420)
        return f.game.dispatch(f.session, {
            id: p.id,
            seq,
            payload: f.protocol.encode(p.req, { activity_id: 60001, type }),
        })
    }

test('official10420/10421 starts at0, charges target rows through4, preserves the active cycle and rolls failures back', () => {
    const f = fixture('permanent-zero-current')
    try {
        f.start()
        const initial = f.decode(
            f.call('ActivityGrowUpEnterReq', { activity_id: 60001 }),
            'CSProtoSyncGrowupExcultivationData',
        )
        assert(initial.data[0].datas.every((r) => r.level === 0))
        earned(f)
        assert.equal(entry(f).growupPermanent.levels[1], 0, 'unlocking a companion does not grant a paid level')
        f.call('ActivityGrowUpResetReq', { activity_id: 60001 })
        f.start()
        assert.deepEqual(entry(f).growupRuntime.initialPerks.attributes, {})
        assert.deepEqual(entry(f).growupRuntime.initialPerks.bonds, {})
        const before = structuredClone(f.state()),
            sql = f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10421).rsp) throw Error('zero-upgrade-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => upgrade(f, 40001), /zero-upgrade-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
                sql,
            )
        } finally {
            f.protocol.encode = encode
        }
        for (let level = 1; level <= 4; level++) {
            const packets = upgrade(f, 40000 + level)
            assert.equal(
                f.decode(packets, 'CSProtoSyncGrowupExcultivationData').data[0].datas.find((r) => r.type === 1).level,
                level,
            )
            assert.equal(money(f), String(20 - level * 5))
            upgrade(f, 40000 + level)
            assert.equal(money(f), String(20 - level * 5), 'same request cannot charge a second time')
        }
        assert.deepEqual(f.g(), before.activities[60001].growup)
        assert.deepEqual(entry(f).growupRuntime.initialPerks, before.activities[60001].growupRuntime.initialPerks)
        assert.equal(Object.keys(entry(f).growupPermanent.upgrades).length, 4)
        assert.throws(() => upgrade(f, 40005), { code: ErrorCode.ActivityGrowUpInvalidParam })
        f.call('ActivityGrowUpResetReq', { activity_id: 60001 })
        f.start()
        assert.deepEqual(entry(f).growupRuntime.initialPerks.attributes, { 101: 5, 102: 5, 103: 5, 104: 5 })
        assert.equal(entry(f).growupRuntime.initialPerks.bonds[100], 20)
    } finally {
        f.store.close()
    }
})

test('login preserves version1 free and paid levels; newly earned companions on that account start at0', () => {
    const name = 'permanent-legacy-zero-current',
        f = fixture(name)
    try {
        f.start()
        earned(f)
        f.store.transact(f.session.id, 0, (s) => {
            const ledger = s.activities[60001].growupPermanent
            // Exact old-policy ledger: free1 plus one real historical payment.
            ledger.version = 1
            delete ledger.base_levels
            Object.keys(ledger.levels).forEach((key) => {
                ledger.levels[key] = 1
            })
            ledger.levels[1] = 2
            ledger.upgrades = {
                historical: {
                    version: 1,
                    type: 1,
                    from: 1,
                    to: 2,
                    currency: 1002,
                    amount: 5,
                    time: f.game.clock() - 100,
                },
            }
        })
        const before = f.state(),
            old = structuredClone(entry(f).growupPermanent),
            newSession = {},
            login = f.protocol.byName.get('CSProtoEnterGame')
        f.game.dispatch(newSession, { id: login.id, seq: 1, payload: f.protocol.encode(login.req, { open_id: name }) })
        Object.assign(f.session, newSession)
        const migrated = entry(f).growupPermanent
        assert.equal(migrated.version, 2)
        assert.deepEqual(migrated.levels, old.levels)
        assert.deepEqual(migrated.upgrades, old.upgrades)
        assert.deepEqual(migrated.endings, old.endings)
        assert.equal(migrated.base_levels[1], 1)
        assert.equal(money(f), '20', 'no fee/refund is invented during preservation')
        assert.deepEqual(entry(f).growupRuntime.initialPerks, before.activities[60001].growupRuntime.initialPerks)
        const another = permanentModel(f.game.activities.growup, 60001).groups.get(6).assistant
        f.call('ActivityGrowUpResetReq', { activity_id: 60001 })
        f.start()
        earned(f, [another])
        assert.equal(entry(f).growupPermanent.levels[1], 2)
        assert.equal(entry(f).growupPermanent.levels[6], 0)
        assert.equal(entry(f).growupPermanent.base_levels[6], 0)
        upgrade(f, 41000, 6)
        assert.equal(entry(f).growupPermanent.levels[6], 1)
        assert.equal(money(f), '15')
        assert.deepEqual(entry(f).growupPermanent.upgrades.historical, old.upgrades.historical)
    } finally {
        f.store.close()
    }
})
