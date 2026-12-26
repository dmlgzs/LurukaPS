import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { repeatClearFixture } from './repeat-clear-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'

test('10502 from repeat settlement advances directly to the next level and 9501 preserves the retry route', () => {
    const f = repeatClearFixture('repeat-settlement-next', ':memory:', {
        storeOptions: { layoutVersion: 5 },
        currentReportClock: true,
    })
    const enter = (level) => f.call('RepeatEventEnterLevelReq', f.request(level))
    try {
        f.edit((s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
            s.player.basic_info.lv = 80
            s.taskRecords.push({ task_id: 108016, count: 1, time: 1 })
        })
        f.login()
        const first = f.win(10101)
        assert.ok(first.battle_complete)
        assert.equal(first.chest_claimed, undefined)
        const prior = f.state()
        assert.throws(
            () => enter(10103),
            (e) => e.code === ErrorCode.RepeatEventLevelLocked,
        )
        assert.throws(
            () => enter(10101),
            (e) => e.code === ErrorCode.InDungeon,
        )
        const encode = f.protocol.encode.bind(f.protocol)
        try {
            f.protocol.encode = (type, value, ...args) => {
                if (type === f.protocol.byId.get(10502).rsp) throw Error('next level ack failed')
                return encode(type, value, ...args)
            }
            assert.throws(() => enter(10102), /next level ack failed/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), prior)
        const packets = enter(10102)
        const next = f.run()
        assert.equal(packets.filter((p) => p.id === 10508).length, 1)
        assert.equal(packets.filter((p) => p.id === 10502).length, 1)
        assert.deepEqual(next.return_world, first.return_world)
        assert.equal(next.instance_id, first.instance_id + 1)
        assert.equal(next.repeat_formation.instance_id, next.instance_id)
        assert.equal(next.map_id, 6559)
        assert.equal(next.repeat_event.level, 10102)
        assert.equal(next.stage_index, 1)
        assert.ok(!next.battle_complete)
        const saved = f.state().repeatEvent.levels['10001:10101']
        assert.equal(saved.mode_save_data[0].win_count, 1)
        assert.ok(!saved.mode_save_data[0].free_stamina_used)
        assert.equal(saved.public_data.frist_pass_reward_fetched, true)
        assert.throws(
            () => enter(10102),
            (e) => e.code === ErrorCode.InDungeon,
        )
        f.call('MultiCampaignPlayerLoadFinish')
        f.advance()
        f.call('EndDungeonScene', { result: 4 })
        assert.equal(f.run().status, 4)
        f.call('CampaignRestart')
        const retry = f.run()
        assert.deepEqual(retry.repeat_event, next.repeat_event)
        assert.equal(retry.repeat_formation.instance_id, retry.instance_id)
        assert.equal(retry.instance_id, next.instance_id + 1)
        f.call('CampaignRestart')
        assert.equal(f.run().instance_id, retry.instance_id)
        f.call('MultiCampaignPlayerLoadFinish')
        f.finish()
        assert.equal(f.state().repeatEvent.levels['10001:10102'].public_data.daily_count, 1)
        const quit = f.call('CampaignQuit')
        assert.equal(quit.filter((p) => p.id === 10508).length, 1)
        assert.equal(f.state().world.map_id, first.return_world.map_id)
        assert.deepEqual(f.state().world.pos, first.return_world.pos)
        assert.deepEqual(f.state().repeatEvent.levels['10001:10101'], saved)
    } finally {
        f.close()
    }
})
