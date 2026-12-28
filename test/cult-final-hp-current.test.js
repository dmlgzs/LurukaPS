import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { enemyDefinition, enemyBaseHpValue } from '../src/enemy-state.js'

// Official20261208022645: initial10009 bytes verified for all17 enemies in
// trial301. These are spawn snapshots, not HP sampled after combat damage.
const official = [
    [5, 7, 119524],
    [5, 6, 119524],
    [5, 5, 119524],
    [5, 4, 119524],
    [5, 3, 117003],
    [5, 2, 117003],
    [5, 1, 117003],
    [5, 0, 117003],
    [6, 7, 119524],
    [6, 6, 119524],
    [6, 5, 119524],
    [6, 4, 119524],
    [6, 3, 125619],
    [6, 2, 125619],
    [6, 1, 125619],
    [6, 0, 125619],
    [7, 0, 741719],
]

test('9610/10009 final cultivation uses configured3x spawn HP and10705/9596 preserve accepted wounds', () => {
    const f = permanentFixture('cult-final-hp-current')
    try {
        f.unlock()
        f.start()
        f.atTrial(3, 1000)
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 301 })
        let s = f.state()
        assert.equal(s.cultTrial.dungeon_id, 32230)
        assert.equal(s.world.map_id, 6552)
        for (const [object, slot, expected] of official) {
            const uid = ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(object)).toString(),
                actor = s.combat.entities[uid],
                definition = enemyDefinition(f.tables, s, uid),
                raw = enemyBaseHpValue(f.tables, definition)
            assert.equal(definition.max_hp, expected, `official full HP for object${object}/slot${slot}`)
            assert.equal(actor.max_hp, expected)
            assert.equal(actor.hp, expected)
            assert.equal(expected, Math.floor(Math.fround(raw * Math.fround(3))))
        }
        const target = ((3n << 56n) | (7n << 32n) | 5n).toString()
        f.call('MultiCampaignPlayerLoaded')
        const start = f.call('StartDungeonClientOk'),
            wire = start
                .filter((p) => p.id === 10009)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).infos)
        assert.equal(wire.find((row) => row.uuid === target).hp, 119524)
        f.call('BattleInfoReduce', {
            base_time: '1800000000001',
            uint64_dic: [f.state().cultTrial.heroes[0].guid, target],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1000, dmg_inc_id: 1 } }],
        })
        s = f.state()
        assert.equal(s.combat.entities[target].hp, 118524)
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        assert.equal(f.state().combat.entities[target].hp, 118524, 'ready replay must not heal an injured encounter')
        assert.equal(f.state().combat.entities[target].max_hp, 119524)
        assert.equal(f.state().cultTrial.current_wave, 1)
    } finally {
        f.store.close()
    }
})
