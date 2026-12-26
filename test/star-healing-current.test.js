import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'
import { heroModules, heroBattleLimits } from '../src/battle.js'
import { observeStarHealing } from '../src/star-healing.js'
import { enemyDefinition } from '../src/enemy-state.js'

test('world exit heals living formation heroes on the 7s/2s clock and 5986 follows 10009', () => {
    const f = hitSpFixture('star-healing-current', { heroIds: [199001, 108001, 108002], storage: { layoutVersion: 5 } })
    const [hero, other, dead] = f.heroes
    const target = f.targets[0]
    const info = (id, s = f.state()) => s.player.heros_info.battle_infos.find((h) => h.hero_id === id)
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const join = () => f.call('ObjHatredIncSync', { inc: true, info: { id: target, player_obj_ids: [f.account] } })
    const exit = () => f.call('HatredResetSync', { obj_id: target, is_player: false })
    const fast = () => f.game.tickCombatEnergy(f.account, { entered: true, id: f.account })
    try {
        f.store.transact(f.account, 0, (s) => {
            s.player.heros_info.heros.find((h) => h.guid === hero).hero_lv = 20
            delete s.combat.energySpecs
        })
        const state = f.state()
        const max = (id) =>
            heroBattleLimits(
                heroModules(
                    f.tables,
                    state,
                    state.player.heros_info.heros.find((h) => h.guid === id),
                ),
            ).hp
        const cap = max(hero),
            otherCap = max(other),
            part = Math.floor(otherCap / 10)
        const food = structuredClone(state.snackBags)
        assert(cap >= 400)
        f.store.transact(f.account, 0, (s) => {
            info(hero, s).hp = cap - 40
            info(other, s).hp = otherCap - part - 1
            Object.assign(info(dead, s), { hp: 0, alive_state: 1 })
        })
        join()
        exit()
        f.advance(3000)
        f.call('HatredResetToHomeSync', { obj_id: target })
        f.advance(3999)
        assert.deepEqual(read(fast(), 5986), [])
        f.advance(1)
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (name, ...args) {
            if (name === this.byId.get(5986).rsp) throw Error('star healing rollback')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(fast, /star healing rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = fast()
        const effects = read(packets, 5986)
        assert.equal(effects.length, 2)
        assert.deepEqual(
            effects.find((x) => x.hero_id === hero),
            { hero_id: hero, add_hp: 40, cur_hp: cap },
        )
        assert.deepEqual(
            effects.find((x) => x.hero_id === other),
            { hero_id: other, add_hp: part, cur_hp: otherCap - 1 },
        )
        assert(packets.findIndex((p) => p.id === 10009) < packets.findIndex((p) => p.id === 5986))
        const vitals = read(packets, 10009).flatMap((d) => d.infos)
        assert(vitals.some((v) => v.uuid === hero && v.hp === cap && v.reason === 5 && v.sp === info(hero, before).sp))
        assert.equal(info(dead).hp, 0)
        assert.deepEqual(read(f.tick(), 5986), [])
        f.advance(1999)
        assert.deepEqual(read(fast(), 5986), [])
        f.advance(1)
        assert.deepEqual(read(f.tick(), 5986), [{ hero_id: other, add_hp: 1, cur_hp: otherCap }])
        assert.equal(f.state().combat.starHealAt, undefined)
        assert.deepEqual(f.state().snackBags, food)
        f.store.transact(f.account, 0, (s) => {
            info(hero, s).hp = cap - 1
        })
        join()
        exit()
        f.advance(6000)
        join()
        f.advance(1500)
        assert.deepEqual(read(fast(), 5986), [])
        assert.equal(info(hero).hp, cap - 1)
        const killed = f.call('BattleInfoReduce', {
            base_time: String(f.time()),
            uint64_dic: [hero, ...f.targets],
            battle_info: f.targets.map((id, index) => ({
                hurt_info: {
                    from_id: '1',
                    tar_id: String(index + 2),
                    hp_change: -enemyDefinition(f.tables, f.state(), id).max_hp,
                    dmg_inc_id: index + 1,
                },
            })),
        })
        assert(killed.some((p) => p.id === 10807))
        f.advance(3000)
        f.call('GamePause', { operate: true, game_time: String(f.time()) })
        f.advance(10000)
        assert.deepEqual(read(fast(), 5986), [])
        f.call('GamePause', { operate: false, game_time: String(f.time()) })
        f.advance(3999)
        assert.deepEqual(read(fast(), 5986), [])
        f.advance(1)
        assert.equal(read(fast(), 5986)[0].cur_hp, cap)
        const battle = { energyRecoverActive: true }
        observeStarHealing({ tables: f.tables, state: { world: { map_id: 620 }, combat: battle } }, battle, false)
        assert.equal(battle.starHealAt, undefined)
        const login = f.login()
        assert.equal(read(login, 5985)[0].cur_value, 70)
    } finally {
        f.close()
    }
})
