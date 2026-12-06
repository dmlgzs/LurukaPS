import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { achievementCatalogue } from '../src/achievements.js'
import { worldBossKillValue } from '../src/world-boss-kill-progress.js'
import { playerBattleRelationTargets } from '../src/player-battle-state.js'
import { noDamageHeroLossObserver } from '../src/world-boss-no-damage.js'
import { friendlyPetBattleInfo } from '../src/friendly-pet-state.js'

test('world boss no-damage observes hero HP throughout the engagement, excludes pets, aborts reconnect and commits only complete accepted kills', () => {
    const f = petModelFixture('world-boss-no-damage-current'),
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        objectId = 200585,
        boss = ((3n << 56n) | BigInt(objectId)).toString(),
        goal = 5010029,
        tokens = [15049, 1, 0, 100, 1, 400069, 1]
    let now = 1800000000,
        stamp = 1800000000000n,
        index = 0,
        session = f.session
    f.game.clock = () => now
    const call = (name, data) => f.call(name, data, session),
        count = () => worldBossKillValue(f.tables, state(), tokens)
    try {
        const model = achievementCatalogue(f.tables),
            goals = model.rows.filter(
                (row) => model.rules.get(row.id).tokens?.[0] === 15049 && model.rules.get(row.id).tokens[1] === 1,
            )
        assert.equal(goals.length, 9)
        assert(goals.every((row) => model.rules.get(row.id).supported))
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [107002], pet: true })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                pet = s.pets[0],
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: hero.guid, pet_id: pet.guid },
                { hero_id: '0', pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = hero.guid
            hero.pet_id = pet.guid
            pet.hero_id = hero.guid
        })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            pet = state().pets[0],
            row = f.tables.find('worldmap_100', objectId),
            xyz = row.position.split('|').map((n) => Math.round(Number(n) * 100))
        call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero.guid, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
            },
        })
        const appear = () => call('TryCreateWorldObj', { objs: [boss] }),
            nextLife = () => {
                const receipt = state().worldBossRespawns.entries['100:' + objectId]
                assert(receipt && receipt.phase === 'cooling')
                now = receipt.available_at
                f.game.tick(f.session.id, session)
                assert.equal(state().combat.entities[boss].hp, enemyDefinition(f.tables, state(), boss).max_hp)
                appear()
            },
            checkpoint = () =>
                f.store.transact(f.session.id, now, (s) => {
                    const definition = enemyDefinition(f.tables, s, boss)
                    s.combat.entities[boss] = {
                        ...definition,
                        ...s.combat.entities[boss],
                        uuid: boss,
                        hp: definition.hp_phases?.at(-1) ?? definition.max_hp,
                        alive_state: 0,
                        sp: 0,
                    }
                }),
            engage = () => {
                const frames = call('ObjHatredIncSync', {
                    inc: true,
                    info: { id: boss, target_obj_ids: [], player_obj_ids: [f.session.id] },
                })
                assert(playerBattleRelationTargets(state()).has(boss))
                assert(
                    state().combat.noDamageBossAttempts?.active[boss],
                    'an accepted new boss relation must open an attempt',
                )
                return frames
            },
            report = (rows) => {
                stamp = stamp + 1n > BigInt(now) * 1000n ? stamp + 1n : BigInt(now) * 1000n + 1n
                return call('BattleInfoReduce', {
                    base_time: String(stamp),
                    uint64_dic: [hero.guid, boss, pet.guid],
                    battle_info: rows.map((hurt_info) => ({ hurt_info })),
                })
            },
            hit = (from, to, delta) => ({
                from_id: String(from),
                tar_id: String(to),
                hp_change: delta,
                dmg_inc_id: ++index,
            }),
            lethal = () => hit(1, 2, -2147483647)
        appear()
        checkpoint()
        report([lethal()])
        assert.equal(count(), 0, 'a death without an observed engagement is not a no-damage victory')
        nextLife()
        checkpoint()
        engage()
        call('HatredResetSync', { is_player: true, obj_id: String(f.session.id), force_reset: false })
        assert.equal(
            state().combat.noDamageBossAttempts.active[boss],
            undefined,
            'leaving battle aborts the engagement',
        )
        engage()
        const moved = structuredClone(state())
        moved.world.map_id = 101
        noDamageHeroLossObserver({ state: moved, tables: f.tables, combatSessionId: session.token })
        assert.equal(moved.combat.noDamageBossAttempts, undefined, 'another map invalidates the old scope')
        const fullHp = state().player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid).hp
        report([hit(2, 1, -1), hit(1, 1, 1)])
        assert.equal(state().player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid).hp, fullHp)
        report([lethal()])
        assert.equal(count(), 0, 'healing back to full never erases an earlier hero loss')
        nextLife()
        checkpoint()
        engage()
        report([lethal(), hit(0, 1, -1)])
        assert.equal(count(), 0, 'a later same-batch hero loss invalidates the lethal row')
        nextLife()
        checkpoint()
        engage()
        const unchangedHeroHp = state().player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid).hp
        report([{ ...hit(2, 1, 0), real_damage: -100 }])
        assert.equal(state().player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid).hp, unchangedHeroHp)
        assert.equal(
            state().combat.noDamageBossAttempts.active[boss].clean,
            true,
            'raw damage without actual hero HP loss does not fail',
        )
        report([hit(2, 3, 0)])
        const petHp = friendlyPetBattleInfo(state(), pet.guid)?.hp
        assert(petHp > 1, 'the actual carried pet must have initialized living HP')
        report([hit(2, 3, -1)])
        assert.equal(friendlyPetBattleInfo(state(), pet.guid).hp, petHp - 1, 'the pet actually lost HP')
        assert.equal(count(), 0)
        assert.equal(state().combat.noDamageBossAttempts.active[boss].clean, true, 'pet damage is explicitly ignored')
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp,
            kill = lethal()
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === 1)) {
                intercepted = true
                throw Error('no-damage-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => report([kill]), /no-damage-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const frames = report([kill])
        assert.equal(count(), 1)
        assert.equal(JSON.parse(disk().state).worldBossNoDamageProgress.revision, 1)
        assert(
            frames.some(
                (p) =>
                    p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((row) => row.id === goal),
            ),
        )
        report([kill])
        assert.equal(count(), 1)
        const facts = new Map()
        assert(worldBossKillValue(f.tables, state(), [15049, 0, 0, 100, 1, 400069, 1], facts) >= 4)
        assert.equal(
            worldBossKillValue(f.tables, state(), tokens, facts),
            1,
            'selector0 cache never leaks into selector1',
        )
        nextLife()
        checkpoint()
        engage()
        const oldConnection = session.token
        session = {}
        call('EnterGame', { open_id: f.name })
        assert.notEqual(session.token, oldConnection, 'reconnect uses a new server connection identity')
        call('MapLoadFinish')
        appear()
        checkpoint()
        const basicBeforeReconnectKill = worldBossKillValue(f.tables, state(), [15049, 0, 0, 100, 1, 400069, 1])
        report([lethal()])
        assert.equal(
            worldBossKillValue(f.tables, state(), [15049, 0, 0, 100, 1, 400069, 1]),
            basicBeforeReconnectKill + 1,
        )
        assert.equal(count(), 1, 'reconnect interrupts the old attempt')
        call('AchievementReward', { u32: goal })
        session = {}
        call('EnterGame', { open_id: f.name })
        assert(state().achievements.entries[goal].claimed)
        assert.equal(count(), 1)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
