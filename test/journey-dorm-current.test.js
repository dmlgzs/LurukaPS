import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { hasPermanentDormResident } from '../src/home-dorm.js'
import { journeyModel } from '../src/journey.js'

test('current6210 occupancy completes the dorm journey immediately and checkout retains the accepted result', () => {
    const f = achievementFixture('journey-dorm-current'),
        encode = f.protocol.encode,
        { tables } = f,
        target = () => f.state().journey.targets[2030022]
    try {
        assert(journeyModel(tables).byTarget.get(2030022).supported)
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted access baseline, not a full main-story/guide replay.
            state.player.basic_info.lv = 15
            state.tasks = []
            state.taskRecords = tables.get('task').map((row) => ({ task_id: row.id, count: 1 }))
            grantRewards(tables, state, [
                { itemtype: 13, itemid: 50011, itemnum: 1 },
                { itemtype: 1, itemid: 101010, itemnum: 1 },
            ])
        })
        f.call('BuildLocate', {
            build_id: 50011,
            locate: { block_id: 101, anchor: gridAnchor(-50, -25), direction: 0 },
        })
        const before = f.state(),
            build = before.home.builds.find((row) => row.build_id === 50011 && row.locate),
            hero = before.player.heros_info.heros.find((row) => row.conf_id === 101010),
            request = { build_guid: build.guid, dorm_index: 1, hero_in: hero.guid, hero_out: '0' }
        assert.equal(tables.get('home_building_group').find((row) => row.groupId === 5001).type, 5)
        assert.equal(target().value, 0, 'a placed but empty dorm is not occupancy')
        assert.equal(hasPermanentDormResident(tables, before), false)
        const responseType = f.protocol.byName.get('CSProtoHomeDormCheckIn').rsp
        f.protocol.encode = function (name, value) {
            if (name === responseType) throw Error('dorm-journey encode rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('HomeDormCheckIn', request), /dorm-journey encode rollback/)
        f.protocol.encode = encode
        assert.deepEqual(f.state().home.builds, before.home.builds)
        assert.equal(target().complete, false)
        const packets = f.call('HomeDormCheckIn', request),
            syncId = f.protocol.byName.get('SCProtoJourneySync').id,
            synced = f.protocol
                .decode('SCJourneySync', packets.find((packet) => packet.id === syncId).payload)
                .journey_target.find((row) => row.target_id === 2030022)
        assert(packets.findIndex((packet) => packet.id === syncId) < packets.findIndex((packet) => packet.id === 6210))
        assert.equal(synced.target_progress[0].condition_val, 1)
        assert.equal(synced.target_reward_status, 1)
        assert.equal(hasPermanentDormResident(tables, f.state()), true)
        assert.equal(target().complete, true)
        const accepted = structuredClone(target())
        f.call('HomeDormCheckIn', request)
        assert.deepEqual(target(), accepted, 'same occupancy request is idempotent')
        const missingActor = structuredClone(f.state())
        missingActor.player.heros_info.heros = missingActor.player.heros_info.heros.filter(
            (row) => row.guid !== hero.guid,
        )
        assert.equal(hasPermanentDormResident(tables, missingActor), false, 'a dangling slot is not an owned actor')
        f.call('HomeDormCheckIn', { ...request, hero_in: '0', hero_out: hero.guid })
        assert.equal(hasPermanentDormResident(tables, f.state()), false)
        assert.deepEqual(target(), accepted, 'checking out cannot erase a completed one-time target')
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
