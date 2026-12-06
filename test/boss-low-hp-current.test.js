import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { heroModules, heroBattleLimits } from '../src/battle.js'
import { achievementCatalogue } from '../src/achievements.js'
import { bossLowHpRule, bossLowHpValue } from '../src/boss-low-hp-progress.js'

test('one surviving low-HP hero boss victory uses accepted final report vitals, rolls back and survives claim/relogin', () => {
    const f = petModelFixture('boss-low-hp-current'),
        state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030071,
        objectId = 200585,
        boss = ((3n << 56n) | BigInt(objectId)).toString(),
        tokens = [16072, 10]
    let session = f.session,
        index = 0
    const call = (name, request) => f.call(name, request, session),
        value = () => bossLowHpValue(f.tables, state(), tokens),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        assert.equal(bossLowHpRule(f.tables, [16072, 0]), false)
        assert.equal(bossLowHpRule(f.tables, [16072, 101]), false)
        assert.equal(bossLowHpRule(f.tables, [16072, 10, 1]), false)
        assert.equal(value(), 0)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [107002, 102001], pet: true })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                other = s.player.heros_info.heros.find((h) => h.conf_id === 102001),
                pet = s.pets[0],
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: hero.guid, pet_id: pet.guid },
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = hero.guid
            hero.pet_id = pet.guid
            pet.hero_id = hero.guid
        })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 102001),
            pet = state().pets[0],
            maxHp = heroBattleLimits(heroModules(f.tables, state(), hero)).hp,
            row = f.tables.find('worldmap_100', objectId),
            xyz = row.position.split('|').map((n) => Math.round(Number(n) * 100))
        assert(maxHp >= 20)
        call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero.guid, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
            },
        })
        call('TryCreateWorldObj', { objs: [boss] })
        f.store.transact(f.session.id, 0, (s) => {
            const definition = enemyDefinition(f.tables, s, boss)
            assert.equal(f.tables.find('enemy', definition.config_id).enemyType, 1)
            s.combat.entities[boss] = {
                ...s.combat.entities[boss],
                ...definition,
                uuid: boss,
                hp: definition.hp_phases?.at(-1) ?? definition.max_hp,
                alive_state: 0,
            }
            const vitals = s.player.heros_info.battle_infos
            Object.assign(
                vitals.find((h) => h.hero_id === hero.guid),
                { hp: Math.max(1, Math.floor(maxHp / 20)), alive_state: 0 },
            )
            Object.assign(
                vitals.find((h) => h.hero_id === other.guid),
                { hp: 1, alive_state: 0 },
            )
        })
        const qualified = structuredClone(state()),
            restore = () => f.store.transact(f.session.id, 0, (s) => Object.assign(s, structuredClone(qualified))),
            hurt = (from_id, tar_id, hp_change, extra = {}) => ({
                from_id,
                tar_id,
                hp_change,
                dmg_inc_id: ++index,
                ...extra,
            }),
            report = (hurts) =>
                call('BattleInfoReduce', {
                    base_time: '1800000000000',
                    uint64_dic: [hero.guid, boss, other.guid, pet.guid],
                    battle_info: hurts.map((hurt_info) => ({ hurt_info })),
                }),
            lethal = () => hurt('4', '2', -0x7fffffff),
            downOther = () => hurt('2', '3', -1)
        report([hurt('1', '2', 0, { cur_hp: 0 })])
        assert(state().combat.entities[boss].hp > 0)
        assert.equal(value(), 0, 'reported absolute zero does not manufacture a victory')
        report([lethal()])
        assert.equal(state().combat.entities[boss].hp, 0)
        assert.equal(value(), 0, 'two living heroes cannot qualify, despite one being low HP')
        assert.equal(state().bossLowHpProgress, undefined)

        // Independent qualified pre-death save checkpoints, not production
        // resurrection, completed quest replay or a fabricated old victory.
        restore()
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(
                s.player.heros_info.battle_infos.find((h) => h.hero_id === other.guid),
                { hp: 0, alive_state: 1 },
            )
            s.player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid).hp = Math.ceil(maxHp / 10)
        })
        report([lethal()])
        assert.equal(value(), 0, 'at or above ten percent does not qualify')
        const exact = structuredClone(state())
        exact.bossLowHpProgress.best.hp = 1
        exact.bossLowHpProgress.best.maxHp = 10
        assert.equal(bossLowHpValue(f.tables, exact, tokens), 0, 'strict boundary uses integer cross multiplication')

        restore()
        report([lethal(), downOther(), hurt('1', '1', maxHp)])
        assert.equal(value(), 0, 'later accepted healing in the same report must be reflected')

        restore()
        const before = structuredClone(state()),
            persisted = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp,
            rows = [lethal(), downOther()]
        let intercepted = false
        f.protocol.encode = function (type, message, ...args) {
            if (type === notice && message.achievements.some((a) => a.id === goal && a.count[0] === 1)) {
                intercepted = true
                throw Error('low-hp-boss-notice-failed')
            }
            return encode.call(this, type, message, ...args)
        }
        assert.throws(() => report(rows), /low-hp-boss-notice-failed/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), persisted)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        const packets = report(rows)
        assert.equal(value(), 1, 'pet final blow counts, pet survival is not a second living hero')
        assert.equal(state().bossLowHpProgress.best.heroGuid, hero.guid)
        assert.equal(state().bossLowHpProgress.best.maxHp, maxHp)
        assert.equal(bossLowHpValue(f.tables, JSON.parse(sql().state), tokens), 1)
        const synced = packets
            .filter((p) => p.id === 9900)
            .flatMap((p) => decode(p).achievements)
            .find((a) => a.id === goal)
        assert.deepEqual(synced.count, [1], 'ten is the percent parameter, not a ten-kill target')
        assert(BigInt(synced.finish_time) > 0n)
        assert(packets.findIndex((p) => p.id === 9900) > packets.findIndex((p) => p.id === 10706))
        const revision = state().bossLowHpProgress.revision
        report(rows)
        report([lethal()])
        assert.equal(
            state().bossLowHpProgress.revision,
            revision,
            'replay and corpse damage cannot create another victory',
        )
        call('AchievementReward', { u32: goal })
        const player = structuredClone(state().player)
        call('AchievementReward', { u32: goal })
        assert.deepEqual(state().player, player)
        session = {}
        f.call('EnterGame', { open_id: f.name }, session)
        assert.equal(value(), 1)
        assert(state().achievements.entries[goal].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
