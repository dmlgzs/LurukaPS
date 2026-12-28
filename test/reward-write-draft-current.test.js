import test from 'node:test'
import assert from 'node:assert/strict'
import { editStatePath, markBorrowedState } from '../src/borrowed-state.js'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { reconcileTechnologyPoints } from '../src/technology-points.js'
import { syncLinkPower } from '../src/currency.js'
import { readDraftField } from '../src/dirty-rows.js'
import { committedPlayer } from './helpers/committed-player.js'

test('reward path editors are lazy, retain unrelated accessors and keep normal mutable caller aliases', () => {
    let reads = 0
    const home = { technology: Object.freeze({ spent: 0, levels: Object.freeze({}) }) }
    Object.defineProperty(home, 'cold', {
        enumerable: true,
        get: () => {
            reads++
            return []
        },
    })
    const state = markBorrowedState({ home })
    assert.equal(reads, 0)
    assert.equal(state.home, home)
    const tech = editStatePath(state, ['home', 'technology'])
    tech.spent = 1
    assert.equal(home.technology.spent, 0)
    assert.notEqual(state.home, home)
    assert.equal(editStatePath(state, ['home', 'technology']), tech)
    assert.equal(reads, 0)
    assert.equal(state.home.technology.levels, home.technology.levels)
    editStatePath(state, ['home', 'technology', 'levels'])[1] = { level: 1 }
    assert.deepEqual(home.technology.levels, {})
    const plain = { home: { technology: { spent: 0 } } },
        original = plain.home.technology
    assert.equal(editStatePath(plain, ['home', 'technology']), original)
    const sealed = Object.freeze({ spent: 2 }),
        lazyHome = {}
    Object.defineProperty(lazyHome, 'technology', { get: () => sealed, enumerable: true })
    state.home = lazyHome
    editStatePath(state, ['home', 'technology']).spent = 3
    assert.equal(lazyHome.technology.spent, 2)
    assert.equal(state.home.technology.spent, 3)
})

test('battle reward writers detach sealed progression and shortcuts and preserve rollback snapshots', async () => {
    const f = petModelFixture('reward-owned-combat')
    try {
        const xp = f.tables.find('dungeon', 10023).userExp,
            level = f.tables
                .get('player_level')
                .find(
                    (row) =>
                        row.id >= 10 &&
                        row.exp > xp &&
                        f.tables
                            .get('home_technology_level')
                            .some((next) => next.id === row.id + 1 && next.technologyCount > 0),
                )
        assert(level)
        const seeds = new Set(f.tables.get('home_seeds').map((row) => row.id)),
            seed = f.tables.get('common_item').find((row) => row.type === 310 && seeds.has(row.subId))
        assert(seed)
        f.store.transact(f.session.id, 0, (state) => {
            state.world.map_id = 100
            state.tasks = []
            state.player.basic_info.lv = level.id
            state.player.basic_info.exp = level.exp - xp + 1
            reconcileTechnologyPoints(f.tables, state)
            syncLinkPower(f.tables, state)
        })
        f.store.flushPending()
        let kind = 'xp',
            fail = true
        const message = f.protocol.byName.get('CSProtoBattleInfoReduce')
        f.game.handlers.set(message.id, (context) => {
            if (kind === 'xp') {
                const home = readDraftField(context.state, 'home')
                Object.freeze(home.technology.pointLedger)
                Object.freeze(home.technology)
                context.state.home = home
            } else if (kind === 'link') {
                const ledger = readDraftField(context.state, 'linkPowerLedger')
                Object.freeze(ledger)
                context.state.linkPowerLedger = ledger
            } else if (kind === 'home') {
                context.state.home = Object.freeze(readDraftField(context.state, 'home'))
            } else {
                const home = readDraftField(context.state, 'home')
                for (const bar of home.shortcuts) {
                    Object.freeze(bar.item_id)
                    Object.freeze(bar)
                }
                Object.freeze(home.shortcuts)
                if (home.autoCropShortcutIds) Object.freeze(home.autoCropShortcutIds)
                context.state.home = home
            }
            const reward =
                kind === 'seed'
                    ? { itemtype: 3, itemid: seed.id, itemnum: 1 }
                    : {
                          itemtype: 10,
                          itemid: kind === 'xp' ? 10 : kind === 'link' ? 22 : 1003,
                          itemnum: kind === 'xp' ? xp : 1,
                      }
            grantRewards(f.tables, context.state, [reward])
            if (fail) throw Error('reward-owned-rollback')
            return {}
        })
        for (const selected of ['xp', 'link', 'home', 'seed']) {
            kind = selected
            fail = true
            const before = structuredClone(f.state()),
                disk = committedPlayer(f.store, f.session.id)
            await assert.rejects(async () => f.call('BattleInfoReduce', { battle_info: [] }), /reward-owned-rollback/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(committedPlayer(f.store, f.session.id), disk)
            fail = false
            await f.call('BattleInfoReduce', { battle_info: [] })
            if (kind === 'xp') {
                assert.equal(f.state().player.basic_info.lv, level.id + 1)
                assert.equal(f.state().player.basic_info.exp, 1)
                assert(f.state().tasks.length > 0)
                assert(f.state().tasks.every((task) => f.state().taskEpochs[task.task_id] > 0))
                assert(f.state().home.technology.pointLedger.levelTotal > before.home.technology.pointLedger.levelTotal)
            } else if (kind === 'link')
                assert.equal(
                    BigInt(f.state().linkPowerLedger.extraTotal),
                    BigInt(before.linkPowerLedger.extraTotal) + 1n,
                )
            else if (kind === 'home')
                assert.equal(BigInt(f.state().home.experienceTotal), BigInt(before.home.experienceTotal) + 1n)
            else {
                assert(
                    f
                        .state()
                        .home.shortcuts.find((bar) => bar.type === 2)
                        .item_id.includes(seed.id),
                )
                assert(f.state().home.autoCropShortcutIds.includes(seed.id))
            }
            f.store.flushPending()
            const saved = committedPlayer(f.store, f.session.id).persisted
            if (kind === 'xp')
                assert.deepEqual(saved.home.technology.pointLedger, f.state().home.technology.pointLedger)
            else if (kind === 'link') assert.deepEqual(saved.linkPowerLedger, f.state().linkPowerLedger)
            else if (kind === 'home') assert.equal(saved.home.experienceTotal, f.state().home.experienceTotal)
            else assert.deepEqual(saved.home.shortcuts, f.state().home.shortcuts)
        }
    } finally {
        f.store.close()
    }
})
