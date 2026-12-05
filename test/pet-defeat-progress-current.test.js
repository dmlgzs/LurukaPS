import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { heroModules, petModules, heroBattleLimits } from '../src/battle.js'
import { combatState } from '../src/combat-state.js'
import { achievementCatalogue } from '../src/achievements.js'
import { parseRewards } from '../src/rewards.js'

test('accepted companion falls drive PetDie once per life and settle the current achievement atomically', () => {
    const f = petModelFixture('pet-defeat-progress-current'),
        encode = f.protocol.encode
    let now = 1800000000,
        session = f.session
    f.game.clock = () => now
    const call = (name, r = {}) => f.call(name, r, session),
        state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        sequences = () => f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all()
    try {
        f.store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const pet = f.owned(500001),
            manager = activeFormationManager(state()),
            heroId = manager.groups.find((g) => g.id === manager.cur_group).control
        call('WearPet', { hero_guid: heroId, pet_guid: pet.guid })
        const hero = state().player.heros_info.heros.find((h) => h.guid === heroId),
            currentPet = state().pets.find((p) => p.guid === pet.guid),
            max = heroBattleLimits(petModules(f.tables, state(), currentPet, [heroModules(f.tables, state(), hero)])).hp
        let enemy
        f.store.transact(session.id, 0, (s) => {
            enemy = currentFixedGroup(f.tables, s, { minHp: 100 }).ids[0]
            // Old diagnostic fields prove neither an initial HP nor a fall.
            combatState(s, now).entities[pet.guid] = { uuid: pet.guid, delta: -999999, reported_hp: 0 }
        })
        assert.equal(state().petDefeatProgress, undefined, 'Owned/GM assets and raw old fields do not invent falls')
        const hit = (index, delta = -max) =>
                call('BattleInfoReduce', {
                    base_time: String(now * 1000 + 1),
                    uint64_dic: [enemy, pet.guid],
                    battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: delta, dmg_inc_id: index } }],
                }),
            before = structuredClone(state()),
            beforeSql = sql(),
            beforeSequences = sequences(),
            noticeType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === noticeType && data.achievements.some((a) => a.id === 5030002 && a.count[0] === 1)) {
                intercepted = true
                throw Error('pet-defeat-achievement-codec')
            }
            return encode.call(this, type, data, ...args)
        }
        assert.throws(() => hit(1), /pet-defeat-achievement-codec/)
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), beforeSql)
        assert.deepEqual(sequences(), beforeSequences)
        f.protocol.encode = encode
        const packets = hit(1),
            notice = packets.find((p) => p.id === 9900),
            achievement = decode(notice).achievements.find((a) => a.id === 5030002),
            model = achievementCatalogue(f.tables)
        assert(model.rules.get(5030002).supported)
        assert.equal(model.rules.get(5030002).sourceKey, 'pet-defeat')
        assert.equal(state().petDefeatProgress.count, '1')
        assert.equal(state().petDefeatProgress.last.actor_id, pet.guid)
        assert.deepEqual(achievement.count, [1])
        assert(BigInt(achievement.finish_time) > 0n)
        hit(1)
        hit(2)
        assert.equal(state().petDefeatProgress.count, '1', 'Retry or a later hit on a downed pet is not another fall')
        const reward = call('AchievementReward', { u32: 5030002 }).find(
            (p) => p.id === f.protocol.byName.get('CSProtoAchievementReward').id,
        )
        assert.deepEqual(decode(reward).rewards, parseRewards(model.byId.get(5030002).reward))
        assert(state().achievements.entries[5030002].claimed)
        session = {}
        call('EnterGame', { open_id: f.name })
        call('MapLoadFinish')
        assert.equal(state().petDefeatProgress.count, '1', 'Loading a downed pet does not create history')
        assert(state().achievements.entries[5030002].claimed)
        now += 20
        f.game.tick(session.id, session)
        hit(3)
        assert.equal(state().petDefeatProgress.count, '2', 'A real second life can fall again')
        assert(state().achievements.entries[5030002].claimed)
        f.store.flushPending()
        assert.equal(JSON.parse(sql().state).petDefeatProgress.count, '2')
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
