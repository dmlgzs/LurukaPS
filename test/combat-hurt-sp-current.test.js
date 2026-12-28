import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { expandBattleReport } from '../src/combat-state.js'
import { enemyHpView } from '../src/enemy-hp-phases.js'

test('ordinary hurt SP notifications do not feed report hundredths back into the native whole-point receiver', () => {
    const f = petModelFixture('combat-hurt-sp-current')
    let hero, enemy
    const savedHero = () => f.state().player.heros_info.battle_infos.find((row) => row.hero_id === hero)
    const report = (index, from, target, values) =>
        f.call('BattleInfoReduce', {
            base_time: '1800000000001',
            uint64_dic: [from, target],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: index, ...values } }],
        })
    const notify = (packets, index) =>
        packets
            .filter((p) => p.id === 10706)
            .flatMap((p) => expandBattleReport(f.protocol.decode(f.protocol.byId.get(10706).rsp, p.payload)))
            .find((row) => row.hurt_info?.dmg_inc_id === index)?.hurt_info
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            hero = s.player.heros_info.heros[0].guid
            const saved = s.player.heros_info.battle_infos.find((row) => row.hero_id === hero)
            assert(saved.hp > 20)
            saved.sp = 100
            enemy = currentFixedGroup(f.tables, s).ids[0]
        })
        let clientSp = 100
        // Current ParseInfo06000723 multiplies the snapshot by100. Current
        // SyncHurtInfo / BNetSyncSystem consume the response value directly.
        for (let index = 1; index <= 8; index++) {
            const row = notify(report(index, enemy, hero, { from_sp: 0, tar_sp: clientSp * 100 }), index)
            assert(row)
            assert.equal(row.tar_sp, savedHero().sp)
            assert.equal(row.tar_sp, 100, 'one accepted SP unit must not become100 units on every hit')
            assert.equal(row.delta_sp, undefined)
            clientSp = row.tar_sp
            assert(clientSp >= 0 && clientSp <= 100)
        }
        const firstHp = savedHero().hp
        const attack = notify(report(9, hero, enemy, { from_sp: clientSp * 100, tar_sp: 0 }), 9)
        assert.equal(attack.from_sp, 100, 'attacker snapshots use the same response units')
        const before = structuredClone(f.state()),
            sql = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (
                type === f.protocol.byId.get(10706).rsp &&
                value.battle_info?.some((row) => row.hurt_info?.dmg_inc_id === 10)
            )
                throw Error('hurt-sp-canonical-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => report(10, enemy, hero, { hp_change: 0, delta_sp: -300 }), /hurt-sp-canonical-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(
            f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            sql,
        )
        const delta = notify(report(10, enemy, hero, { hp_change: 0, delta_sp: -300 }), 10)
        assert.equal(savedHero().sp, 97)
        assert.equal(delta.tar_sp, 97)
        assert.equal(
            delta.delta_sp,
            undefined,
            'the already applied delta must not be subtracted again by BNetSyncSystem',
        )
        assert.equal(savedHero().hp, firstHp)
        const repaired = notify(report(11, enemy, hero, { hp_change: 0, tar_sp: -2147483648 }), 11)
        assert.equal(repaired.tar_sp, 97, 'an overflowed client snapshot must receive the accepted server SP')
        const omitted = notify(report(12, enemy, hero, { hp_change: 0 }), 12)
        assert.equal(omitted.tar_sp, undefined, 'absence is not an unsolicited energy reset')
        assert.equal(omitted.from_sp, undefined)
        assert.equal(savedHero().sp, 97)
        const staleTarget = notify(report(13, enemy, hero, { hp_change: 0, tar_sp: 10000 }), 13)
        assert.equal(staleTarget.tar_sp, 97, 'target snapshots do not mint positive energy')
        const staleSource = notify(report(14, hero, enemy, { hp_change: 0, from_sp: 10000 }), 14)
        assert.equal(staleSource.from_sp, 97, 'attacker snapshots do not mint positive energy')
        const explicit = notify(report(15, enemy, hero, { hp_change: 0, tar_sp: 9400, delta_sp: -300 }), 15)
        assert.equal(explicit.tar_sp, 94, 'a supplied snapshot does not hide an explicit negative delta')
        assert.equal(explicit.delta_sp, undefined, 'the accepted delta is not subtracted a second time by the receiver')
        // hp_change is optional in the current wire type. A numbered SP
        // debit still represents one event and needs the same 10706 response.
        const debit = () => notify(report(16, enemy, hero, { hp_change: undefined, delta_sp: -300 }), 16)
        const hpBefore = savedHero().hp
        const firstDebit = debit()
        assert.equal(firstDebit.hp_change, undefined)
        assert.equal(firstDebit.tar_sp, 91)
        const retried = debit()
        assert.equal(savedHero().hp, hpBefore)
        assert.equal(savedHero().sp, 91)
        assert.equal(retried.tar_sp, 91)
        assert.equal(retried.delta_sp, undefined)
        // Match OnSocket 10706: two hits on the same enemy, then a return
        // hit in the same report. Client snapshots are not server vitals.
        const heroBefore = savedHero().hp
        const enemyBefore = f.state().combat.entities[enemy].hp
        const batch = f.call('BattleInfoReduce', {
            base_time: '1800000000002',
            uint64_dic: [hero, enemy],
            battle_info: [
                { hurt_info: { from_id: '1', tar_id: '2', hp_change: -2, dmg_inc_id: 17, from_hp: 999999 } },
                { hurt_info: { from_id: '1', tar_id: '2', hp_change: -3, dmg_inc_id: 18 } },
                { hurt_info: { from_id: '2', tar_id: '1', hp_change: -4, dmg_inc_id: 19 } },
            ],
        })
        const hp = heroBefore - 4,
            total = enemyBefore - 5,
            monster = enemyHpView(f.state().combat.entities[enemy], total).hp
        assert.equal(savedHero().hp, hp)
        assert.equal(f.state().combat.entities[enemy].hp, total)
        assert.deepEqual(
            [17, 18, 19].map((i) => {
                const h = notify(batch, i)
                return [h.cur_hp, h.from_hp, h.hp_change]
            }),
            [
                [monster, hp, -2],
                [monster, hp, -3],
                [hp, monster, -4],
            ],
        )
        const self = notify(report(20, hero, hero, { hp_change: -1, from_hp: 0 }), 20)
        assert.equal(self.cur_hp, hp - 1)
        assert.equal(self.from_hp, hp - 1)
    } finally {
        f.store.close()
    }
})
