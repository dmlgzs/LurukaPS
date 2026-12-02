import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { maximumLevel } from '../src/handlers/progression.js'
import { journeyModel } from '../src/journey.js'
import { levelUpSuccessFacts, levelUpSuccessRule } from '../src/level-up-success.js'

test('current6001 and6047 successes complete only the two first-upgrade goals before ACK, atomically and durably without level backfill', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base)
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1,
        session = {}
    const call = (name, request = {}, selected = session) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(selected, { id: e.id, seq: seq++, payload: protocol.encode(e.req, request) })
    }
    const state = () => store.load(session.id).state
    const target = (id) => state().journey.targets[id]
    const saved = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
    const failJourney = (fn) => {
        const before = structuredClone(state()),
            sql = saved(),
            encode = protocol.encode
        protocol.encode = function (name, value) {
            if (name === protocol.byName.get('SCProtoJourneySync').rsp) throw Error('level-goal-codec')
            return encode.call(this, name, value)
        }
        try {
            assert.throws(fn, /level-goal-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before, 'costs, actor level, source facts and journey target all roll back')
        assert.deepEqual(saved(), sql, 'failed first packet encoding cannot persist a paid upgrade')
    }
    const assertCallback = (packets, name, id) => {
        const responseId = protocol.byName.get('CSProto' + name).id,
            syncId = protocol.byName.get('SCProtoJourneySync').id,
            before = packets.findIndex((p) => p.id === syncId),
            callback = packets.findIndex((p) => p.id === responseId)
        assert(before >= 0 && before < callback, 'current goal cache is populated before success callback')
        const sync = protocol.decode(protocol.byName.get('SCProtoJourneySync').rsp, packets[before].payload),
            row = sync.journey_target.find((r) => r.target_id === id)
        assert.equal(row.target_progress[0].condition_val, 1)
        assert.equal(row.target_reward_status, 1)
        assert.equal(target(id).complete, true)
    }
    try {
        assert(levelUpSuccessRule([15000, 0, 1]))
        assert(!levelUpSuccessRule([15000, 0, 2]), 'larger counting policy is not guessed')
        call('EnterGame', { open_id: 'current-first-level-goals' })
        const model = journeyModel(tables)
        assert.equal(model.byTarget.get(4050009).supported, true)
        assert.equal(model.byTarget.get(4050108).supported, true)
        const soulConfig = tables
            .get('soulessence')
            .find(
                (row) =>
                    row.attribute > 0 &&
                    tables.get('soulessence_level').some((level) => level.rarity === row.rarity && level.lv === 6),
            )
        assert(soulConfig, 'selected soul uses an actual current level curve')
        let heroGuid, soulGuid, previousHeroLevel
        store.transact(session.id, 0, (s) => {
            s.player.basic_info.lv = 30
            const cap = maximumLevel(tables.get('hero_level'), 30),
                existing = tables.get('hero_level').find((row) => row.lv < cap && row.exp > 100)
            assert(existing, 'actual current hero curve has a non-leveling100XP checkpoint')
            const hero = s.player.heros_info.heros[0]
            heroGuid = hero.guid
            hero.hero_lv = existing.lv
            hero.hero_exp = 0
            previousHeroLevel = hero.hero_lv
            grantRewards(tables, s, [
                { itemtype: 10, itemid: 2, itemnum: 1000000 },
                { itemtype: 3, itemid: 400000, itemnum: 3 },
                { itemtype: 3, itemid: 400003, itemnum: 10 },
                { itemtype: 9, itemid: soulConfig.id, itemnum: 1 },
            ])
            const soul = s.player.soulessence_infos.soulessences.find((row) => row.id === soulConfig.id)
            soulGuid = soul.guid
            soul.lv = 5
            soul.exp = 0
        })
        session = {}
        call('EnterGame', { open_id: 'current-first-level-goals' })
        assert.equal(target(4050009).value, 0, 'already held hero levels do not imply past upgrade events')
        assert.equal(target(4050108).value, 0, 'already held soul levels do not imply past upgrade events')
        assert.equal(state().levelUpSuccesses, undefined)
        assert.throws(() => call('LvUpHero', { hero_id: heroGuid, items: [{ item_id: 99999999, item_num: 1 }] }))
        assert.throws(() => call('ComposeSoulEssence', { guid: soulGuid, costs: [soulGuid] }), /self soul/)
        assert.equal(state().levelUpSuccesses, undefined)
        call('LvUpHero', { hero_id: heroGuid, items: [{ item_id: 400000, item_num: 1 }] })
        assert.equal(state().player.heros_info.heros.find((h) => h.guid === heroGuid).hero_lv, previousHeroLevel)
        assert.equal(target(4050009).value, 0, 'successfully adding XP without gaining a level is not success')
        const heroRequest = { hero_id: heroGuid, items: [{ item_id: 400003, item_num: 1 }] }
        failJourney(() => call('LvUpHero', heroRequest))
        assertCallback(call('LvUpHero', heroRequest), 'LvUpHero', 4050009)
        assert(state().player.heros_info.heros.find((h) => h.guid === heroGuid).hero_lv > previousHeroLevel)
        assert.equal(target(4050108).value, 0, 'hero progression cannot supply soul success')
        const curve = tables.get('soulessence_level').filter((row) => row.rarity === soulConfig.rarity),
            current = curve.find((row) => row.lv === 5),
            next = curve.find((row) => row.lv === 6),
            amount = Math.ceil(
                (next.exp_all - current.exp_all) / Number(tables.find('common_item', 400003).useFunction),
            ),
            soulRequest = { guid: soulGuid, cost_items: [{ id: 400003, num: amount }] }
        failJourney(() => call('ComposeSoulEssence', soulRequest))
        assertCallback(call('ComposeSoulEssence', soulRequest), 'ComposeSoulEssence', 4050108)
        assert(state().player.soulessence_infos.soulessences.find((row) => row.guid === soulGuid).lv > 5)
        assert.deepEqual(levelUpSuccessFacts(state()), { version: 1, hero: true, soul: true, revision: 2 })
        store.flushPending()
        const persisted = JSON.parse(saved().state)
        assert.deepEqual(persisted.levelUpSuccesses, levelUpSuccessFacts(state()))
        call('EnterGame', { open_id: 'current-first-level-goals' }, {})
        assert.equal(target(4050009).value, 1)
        assert.equal(target(4050108).value, 1)
        assert.equal(state().levelUpSuccesses.revision, 2, 'relogin neither clears facts nor re-counts current levels')
    } finally {
        store.close()
    }
})
