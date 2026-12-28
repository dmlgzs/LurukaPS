import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { parseRewards } from '../src/rewards.js'
import { committedPlayer } from './helpers/committed-player.js'
import { isQueryDraft } from '../src/query-draft.js'

test('matched native combo reports record lifetime peaks with exact uint64 damage and atomic achievement settlement', () => {
    const f = petModelFixture('combo-progress-current'),
        encode = f.protocol.encode
    let session = f.session
    const call = (name, r = {}) => f.call(name, r, session),
        state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
    if (f.store.layoutVersion === 5) {
        const transact = f.store.transact
        f.store.transact = function (id, message, apply, options) {
            if ([11231, 11232].includes(message)) {
                // Starting a combo joins the pending combat state. Ending one can
                // settle achievements and keeps the durable local transaction.
                assert.equal(message === 11231 ? options.defer : options.local, true)
                const run = apply
                apply = (draft, tx) => {
                    assert(message === 11231 || isQueryDraft(draft))
                    return run(draft, tx)
                }
            }
            return transact.call(this, id, message, apply, options)
        }
    }
    try {
        const model = achievementCatalogue(f.tables),
            ids = [5030043, 5030044, 5030045, 5030046, 5030047, 5030048]
        assert(
            ids.every((id) => model.rules.get(id).supported),
            'current ComboNum and ComboDamage leaves must have sources',
        )
        f.store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const huge = '9007199254740993'
        call('ComboEnd', { combo_num: 1000, combo_damage: huge })
        assert.equal(
            state().comboProgress,
            undefined,
            'an unpaired end and old raw combo metadata cannot create history',
        )
        const start = call('ComboStart')
        assert.equal(
            start.some((p) => p.id === 11231),
            false,
        )
        f.store.transact(
            session.id,
            0,
            (s) => {
                s.flags.comboPendingProbe = true
            },
            { defer: true },
        )
        const before = structuredClone(state()),
            saved = sql(),
            pending = f.store.pending.get(session.id),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all()
        const type = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (name, data, ...args) {
            if (name === type && data.achievements.some((a) => a.id === 5030043 && a.count[0] === 100)) {
                intercepted = true
                throw Error('combo-progress-notice-failed')
            }
            return encode.call(this, name, data, ...args)
        }
        assert.throws(() => call('ComboEnd', { combo_num: 100, combo_damage: '50000' }), /combo-progress-notice-failed/)
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), saved)
        assert.strictEqual(f.store.pending.get(session.id), pending)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        f.protocol.encode = encode
        const packets = call('ComboEnd', { combo_num: 100, combo_damage: '50000' })
        assert.equal(
            packets.some((p) => p.id === 11232),
            false,
            'the native end remains a no-reply report',
        )
        assert.equal(state().comboProgress.maxCount, 100)
        assert.equal(state().comboProgress.maxDamage, '50000')
        assert.equal(committedPlayer(f.store, session.id).persisted.comboProgress.maxDamage, '50000')
        const notices = packets
            .filter((p) => p.id === 9900)
            .map(decode)
            .flatMap((p) => p.achievements)
        assert.deepEqual(notices.find((a) => a.id === 5030043).count, [100])
        assert.deepEqual(notices.find((a) => a.id === 5030046).count, [50000])
        const peaks = structuredClone(state().comboProgress)
        call('ComboEnd', { combo_num: 1000, combo_damage: huge })
        assert.deepEqual(state().comboProgress, peaks, 'a closed combo cannot be replayed with a larger result')
        call('ComboStart')
        session = {}
        call('EnterGame', { open_id: f.name })
        call('MapLoadFinish')
        call('ComboEnd', { combo_num: 1000, combo_damage: huge })
        assert.deepEqual(state().comboProgress, peaks, 'reconnect cannot consume a previous entry start')
        call('ComboStart')
        const large = call('ComboEnd', { combo_num: 1000, combo_damage: huge })
        assert.equal(
            state().comboProgress.maxCount,
            1000,
            'native1000 is not capped at the UI999+ label or added to old100',
        )
        assert.equal(
            state().comboProgress.maxDamage,
            huge,
            'damage above Number.MAX_SAFE_INTEGER keeps exact uint64 precision',
        )
        const earned = large
            .filter((p) => p.id === 9900)
            .map(decode)
            .flatMap((p) => p.achievements)
        assert.deepEqual(earned.find((a) => a.id === 5030045).count, [1000])
        assert.deepEqual(earned.find((a) => a.id === 5030048).count, [500000])
        const completed = structuredClone(state().comboProgress)
        call('ComboStart')
        call('ComboEnd', { combo_num: 6, combo_damage: '6' })
        assert.deepEqual(state().comboProgress, completed, 'a smaller combo cannot downgrade lifetime best values')
        for (const id of [5030045, 5030048]) {
            const response = call('AchievementReward', { u32: id }).find((p) => p.id === 9902)
            assert.deepEqual(decode(response).rewards, parseRewards(model.byId.get(id).reward))
            assert(state().achievements.entries[id].claimed)
        }
        const player = structuredClone(state().player)
        for (const id of [5030045, 5030048]) call('AchievementReward', { u32: id })
        assert.deepEqual(state().player, player)
        session = {}
        call('EnterGame', { open_id: f.name })
        assert.deepEqual(state().comboProgress, completed)
        assert(state().achievements.entries[5030045].claimed && state().achievements.entries[5030048].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
