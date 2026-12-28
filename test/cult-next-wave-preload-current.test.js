import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('11234 can preload the immediate next wave before the buffered10705 death, without activating it or skipping waves', () => {
    const f = permanentFixture('cult-next-wave-preload')
    const ids = (object) =>
        f
            .state()
            .worldObjects[`${f.state().world.map_id}:${object}`].expand_data.battle_group.monsters.map((m) => m.uid)
    try {
        f.unlock()
        f.start()
        f.atTrial(1, 90)
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        const before = f.state(),
            map = before.world.map_id
        assert.equal(before.cultTrial.current_wave, 1)
        const nextIds = ids(6)
        const reply = f.decode(f.call('TryCreateWorldObj', { objs: nextIds }), 'CSProtoTryCreateWorldObj')
        assert.equal(reply.objs.length, 8)
        assert.equal(f.state().worldObjects[`${map}:6`].active, false)
        assert.equal(f.state().combat.enemyActivations[((3n << 56n) | 6n).toString()].active, false)
        assert.equal(f.state().cultTrial.current_wave, 1)
        const nextHp = f.state().combat.entities[nextIds[0]].hp
        f.call('BattleInfoReduce', {
            uint64_dic: [f.state().cultTrial.pets[0].guid, nextIds[0]],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -nextHp,
                        dmg_inc_id: 99,
                        verify_info: { op_time: '0' },
                    },
                },
            ],
            base_time: String(f.game.clock() * 1000),
        })
        assert.equal(
            f.state().combat.entities[nextIds[0]].hp,
            nextHp,
            'a presentation preload cannot kill or complete a future wave',
        )
        assert.throws(() => f.call('TryCreateWorldObj', { objs: ids(7) }), { code: ErrorCode.InvalidTarget })
        const get = f.tables.get
        let waveReads = 0
        f.tables.get = function (name) {
            if (name === 'game_events_cul_trial_wave') waveReads++
            return get.call(this, name)
        }
        try {
            const packets = f.kill()
            assert.equal(waveReads, 1, 'one current execution plan per accepted wave transition')
            assert.equal(packets.filter((p) => p.id === 9505).length, 1)
            assert.equal(packets.filter((p) => p.id === 9103).length, 1)
        } finally {
            f.tables.get = get
        }
        assert.equal(f.state().cultTrial.current_wave, 2)
        assert.equal(f.state().cultTrial.completed_waves, 1)
        assert.equal(f.state().worldObjects[`${map}:6`].active, true)
        assert(f.state().worldObjects[`${map}:6`].expand_data.battle_group.monsters.every((m) => m.hp > 0))
        assert.equal(
            f.decode(f.call('TryCreateWorldObj', { objs: nextIds }), 'CSProtoTryCreateWorldObj').objs.length,
            8,
        )
    } finally {
        f.store.close()
    }
})
