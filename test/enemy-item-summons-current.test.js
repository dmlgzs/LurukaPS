import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { ensureCultTrialScene } from '../src/cult-trial.js'

test('11147 retires the oldest shared lava before 11148 and the surviving pool before 10807', () => {
    const f = qualifiedGrowupFixture('enemy-item-summons')
    try {
        const trial = { activity_id: 60002, trial_id: 211 }
        f.store.transact(f.session.id, 0, (state) => {
            const g = state.activities[60002].growup
            Object.assign(g, {
                cur_stage: 2,
                cur_growup_trail_stage: 2,
                trails: [{ trail_id: 111, star: 3, score: '6000', rate: 10000, guid: g.guid }],
            })
        })
        f.call('SelectCultTrial', trial)
        f.call('EnterCultTrial', trial)
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s.cultTrial, { completed_waves: 2, current_wave: 3 })
            ensureCultTrialScene(f.tables, s, f.game.clock())
        })
        const owner = ((3n << 56n) | 7n).toString()
        const enemy = f.state().combat.entities[owner]
        assert.equal(enemy.config_id, 400092)
        assert.equal(f.state().world.map_id, 6574)
        const send = (index) =>
            f.call('CreateSummon', {
                unit_id: owner,
                summon_info: {
                    summon_type: 2,
                    config_id: 480159,
                    skill_id: index === 1 ? 40009202 : 40009208,
                    element_id: 0,
                },
                verify_info: { battle_index: String(index) },
            })
        const read = (packets, id) =>
            packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
        const prior = read(send(100), 11148)[0].unit_id
        const home = () => read(f.call('HatredResetToHomeSync', { obj_id: owner }), 11147)
        assert.deepEqual(home(), [{ unit_id: prior, reason: 4 }])
        assert.deepEqual(home(), [])
        f.call('RemoveSummon', { unit_id: prior, op: 0 })
        const ids = []
        for (let index = 1; index <= 20; index++) {
            const result = send(index)
            assert.equal(read(result, 11147).length, 0)
            ids.push(read(result, 11148)[0].unit_id)
        }
        const encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(11147).rsp) throw Error('removal rollback')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => send(21), /removal rollback/)
        } finally {
            f.protocol.encode = encode
        }
        for (const index of [21, 22]) {
            const packets = send(index)
            assert.deepEqual(
                packets.map((p) => p.id).filter((id) => [11147, 11148].includes(id)),
                [11147, 11148],
            )
            assert.deepEqual(read(packets, 11147), [{ unit_id: ids[index - 21], reason: 3 }])
            ids.push(read(packets, 11148)[0].unit_id)
        }
        assert.equal(read(send(22), 11147).length, 0)
        assert.equal(read(send(1), 11148)[0].unit_id, '0')
        f.call('RemoveSummon', { unit_id: ids[0], op: 0 })
        assert.equal(f.state().combat.summons[ids[0]], undefined)
        let finish
        for (const [phase, hp] of enemy.hp_phases.entries()) {
            finish = f.call('BattleInfoReduce', {
                uint64_dic: [f.state().cultTrial.heroes[0].guid, owner],
                base_time: String(f.game.clock() * 1000 + phase),
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -hp, dmg_inc_id: phase + 1 } }],
            })
            if (phase + 1 < enemy.hp_phases.length) assert.equal(read(finish, 11147).length, 0)
        }
        assert.equal(f.state().combat.entities[owner].hp, 0)
        assert.equal(f.state().combat.entities[owner].config_id, 400092)
        assert(
            finish.some((p) => p.id === 10807),
            JSON.stringify(finish.map((p) => p.id)),
        )
        assert.deepEqual(
            read(finish, 11147),
            ids.slice(2).map((unit_id) => ({ unit_id, reason: 4 })),
        )
        assert(finish.findLastIndex((p) => p.id === 11147) < finish.findIndex((p) => p.id === 10807))
        assert(f.state().cultTrial.battle_complete)
        for (const id of ids.slice(1)) f.call('RemoveSummon', { unit_id: id, op: 0 })
        assert.deepEqual(f.state().combat.summons, {})
    } finally {
        f.store.close()
    }
})
