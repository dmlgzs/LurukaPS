import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { expandBattleReport } from '../src/combat-state.js'

// Current AliveProperty0600b112: LocalHp = hp + totalDamageIndexValue.
// Current DamageService0600071e / AliveProperty0600b159: only hurt NTF
// retires its matching index. ObjBattleInfo updates the authoritative HP only.
class CurrentHeroHpConsumer {
    hp
    pending = new Map()
    constructor(hp) {
        this.hp = hp
    }
    get localHp() {
        return this.hp + [...this.pending.values()].reduce((sum, delta) => sum + delta, 0)
    }
    consume(f, packets, hero) {
        for (const p of packets) {
            if (p.id === 10009) {
                const data = f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
                for (const row of data.infos ?? []) if (row.uuid === hero) this.hp = row.hp
            }
            if (p.id === 10706) {
                const data = f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
                for (const row of expandBattleReport(data)) {
                    if (row.hurt_info?.tar_id === hero) this.pending.delete(row.hurt_info.dmg_inc_id)
                }
            }
        }
    }
}

test('ordinary hero hurt NTF clears its current predictive damage index so later attacks can reach zero without overriding real immunity', () => {
    const f = petModelFixture('hero-damage-index-current')
    let hero, source
    const hp = () => f.state().player.heros_info.battle_infos.find((row) => row.hero_id === hero).hp
    const hurt = (index, delta, extra = {}) =>
        f.call('BattleInfoReduce', {
            base_time: '1800000000001',
            uint64_dic: [source, hero],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: delta,
                        dmg_inc_id: index,
                        real_damage: -60,
                        ...extra,
                    },
                },
            ],
        })
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            hero = s.player.heros_info.heros[0].guid
            const saved = s.player.heros_info.battle_infos.find((row) => row.hero_id === hero)
            assert(saved.hp >= 200)
            saved.hp = 200 // Trusted partial-health checkpoint, no battle outcome injected.
            source = currentFixedGroup(f.tables, s).ids[0]
        })
        const client = new CurrentHeroHpConsumer(hp())
        client.pending.set(1, -60)
        const packets = hurt(1, -60)
        client.consume(f, packets, hero)
        assert.equal(hp(), 140)
        assert.equal(client.pending.size, 0, '10009 alone cannot retire the client damage index')
        assert.equal(client.localHp, 140)
        const life = packets.findIndex(
                (p) =>
                    p.id === 10009 &&
                    f.protocol
                        .decode(f.protocol.byId.get(10009).rsp, p.payload)
                        .infos?.some((row) => row.uuid === hero),
            ),
            receipt = packets.findIndex(
                (p) =>
                    p.id === 10706 &&
                    expandBattleReport(f.protocol.decode(f.protocol.byId.get(10706).rsp, p.payload)).some(
                        (row) => row.hurt_info?.tar_id === hero && row.hurt_info.dmg_inc_id === 1,
                    ),
            )
        //10705 is a report, not the callback which releases DamageIndex.
        // Preserve the actual10009 -> matching10706 ordering contract.
        assert(life >= 0 && receipt > life)
        client.consume(f, hurt(1, -60), hero)
        assert.equal(hp(), 140, 'a new-sequence duplicate index returns HP without applying damage twice')
        assert.equal(client.pending.size, 0)
        const before = structuredClone(f.state()),
            saved = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (
                type === f.protocol.byId.get(10706).rsp &&
                value.battle_info?.some((row) => row.hurt_info?.dmg_inc_id === 2)
            )
                throw Error('hero-hurt-receipt-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => hurt(2, 0, { hpLocked: true, real_damage: -156 }), /hero-hurt-receipt-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(
            f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            saved,
        )
        // Preserve an accepted zero-delta/lock flag rather than substituting
        // expected damage. This is a protocol boundary probe, not a played
        // scene-lock or shield producer.
        client.pending.set(2, 0)
        client.consume(f, hurt(2, 0, { hpLocked: true, real_damage: -156 }), hero)
        assert.equal(hp(), 140)
        assert.equal(client.pending.size, 0)
        for (const index of [3, 4, 5]) {
            const amount = Math.min(60, Math.max(0, client.localHp))
            assert(amount > 0, 'current LocalHp must not be exhausted by unacknowledged earlier hits')
            client.pending.set(index, -amount)
            client.consume(f, hurt(index, -amount), hero)
            assert.equal(client.pending.size, 0)
            assert.equal(client.localHp, hp())
        }
        assert.equal(hp(), 0)
        assert.equal(f.state().player.heros_info.battle_infos.find((row) => row.hero_id === hero).alive_state, 1)
    } finally {
        f.store.close()
    }
})
