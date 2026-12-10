import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cult-archive-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'

test('9610/10705 archived cultivation uses one scaled HP definition for spawn, damage and ready replay', () => {
    const f = fixture('cult-archive-hp-current')
    try {
        f.start()
        f.complete() // Trusted saved completion fixture, not a training replay.
        f.call('ArchiveGrowupData', { activity_id: 60001, starting_id: 101, archive_id: 1 })
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = f.tables.get('task').map((r) => ({ task_id: r.id, count: 1 }))
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
        })
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 306, archive_id: 1 })
        const id = ((3n << 56n) | 5n).toString(),
            expected = 403265,
            initial = f.state().combat.entities[id]
        assert.equal(enemyDefinition(f.tables, f.state(), id).max_hp, expected)
        assert.equal(initial.max_hp, expected)
        assert.equal(initial.hp, expected)
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        f.call('BattleInfoReduce', {
            base_time: '1800000000001',
            uint64_dic: [f.state().cultTrial.heroes[0].guid, id],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1000, dmg_inc_id: 1 } }],
        })
        const hurt = f.state().combat.entities[id]
        assert.equal(hurt.max_hp, expected)
        assert.equal(
            hurt.hp,
            expected - 1000,
            'the first hit cannot replace the scaled maximum with an unscaled definition',
        )
        f.call('MultiCampaignPlayerLoaded')
        assert.equal(f.state().combat.entities[id].hp, expected - 1000)
    } finally {
        f.store.close()
    }
})
