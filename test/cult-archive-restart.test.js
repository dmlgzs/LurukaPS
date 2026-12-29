import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cult-archive-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { permanentFixture } from './growup-permanent-fixture.js'

test('9611 only restarts the active normal trial, including the zero-id legacy request', () => {
    const f = permanentFixture('cult-normal-restart-gates')
    const normal = { activity_id: 60001, trial_id: 101 }
    try {
        f.unlock()
        f.start()
        f.atTrial(1, 248)
        const initial = structuredClone(f.state())
        assert.throws(() => f.call('ReEnterCultTrial', normal), { code: ErrorCode.NotInCultTrial })
        assert.deepEqual(f.state(), initial)
        f.call('EnterCultTrial', normal)
        const playing = structuredClone(f.state())
        assert.throws(() => f.call('ReEnterCultTrial', { ...normal, trial_id: 201 }), {
            code: ErrorCode.CultTrailSelectTrialNotEqual,
        })
        assert.deepEqual(f.state(), playing)
        f.call('ReEnterCultTrial', {})
        const next = f.state().cultTrial
        assert.equal(next.instance_id, playing.cultTrial.instance_id + 1)
        assert.deepEqual(next.return_world, playing.cultTrial.return_world)
        assert.equal(next.trial_id, normal.trial_id)
        assert.equal(next.real_start_time, undefined)
    } finally {
        f.store.close()
    }
})
const request = { activity_id: 60001, trial_id: 306, archive_id: 1 }
function ready(f) {
    f.start()
    f.complete()
    f.call('ArchiveGrowupData', { activity_id: 60001, starting_id: 101, archive_id: 1 })
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = f.tables.get('task').map((x) => ({ task_id: x.id, count: 1 }))
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
    })
}
function kill(f) {
    const s = f.state(),
        targets = Object.values(s.combat.entities).filter((x) => x.object_id === s.cultTrial.current_wave + 4)
    f.call('BattleInfoReduce', {
        uint64_dic: [s.cultTrial.heroes[0].guid, ...targets.map((x) => x.uuid)],
        battle_info: targets.map((x, i) => ({ hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -x.hp } })),
        base_time: '0',
    })
}
test('9611 restarts the same independent archive with a new instance and fresh enemies, preserving its original return and party', () => {
    const f = fixture('archive-restart')
    try {
        ready(f)
        const original = f.state(),
            ordinary = f.g()
        f.call('EnterCultTrial', request)
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        kill(f)
        const previous = f.state().cultTrial
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growupArchive.archive[0].growup_train_attr[0].attr_value = 0
        })
        const packets = f.call('ReEnterCultTrial', request),
            run = f.state().cultTrial
        const projected = f.decode(packets, 'CSProtoSyncArchiveGrowupData').data[0].archive[0]
        assert.equal(projected.growup_train_attr[0].attr_value, previous.archive.growup_train_attr[0].attr_value)
        assert.equal(run.instance_id, previous.instance_id + 1)
        assert.deepEqual(run.return_world, previous.return_world)
        assert.deepEqual(
            run.archive,
            previous.archive,
            'Restart retains this fight source, not an archive slot overwritten during the fight',
        )
        assert.equal(run.status, 2)
        assert.equal(run.current_wave, undefined)
        assert.equal(run.completed_waves, undefined)
        assert(Object.values(f.state().combat.entities).every((x) => x.hp === x.max_hp && x.hp > 0))
        assert.equal(f.decode(packets, 'CSProtoCampaignInfoSync').score, 0)
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        assert.equal(f.state().cultTrial.current_wave, 1)
        assert.equal(f.state().worldObjects['6557:5'].active, true)
        assert.equal(f.state().worldObjects['6557:5'].complete, false)
        assert.deepEqual(f.g(), ordinary)
        const exit = f.call('WorldPoint', { point_id: 0 })
        assert.equal(
            f.decode(exit, 'CSProtoSyncArchiveGrowupData').data[0].archive[0].growup_train_attr[0].attr_value,
            0,
        )
        assert.equal(f.state().world.map_id, 200)
        assert.deepEqual(
            f.state().player.group_mgrs.filter((x) => x.type !== 8),
            original.player.group_mgrs.filter((x) => x.type !== 8),
        )
    } finally {
        f.store.close()
    }
})
test('9611 validates the active archive and keeps both source and instance intact on encoding failure', () => {
    const f = fixture('archive-restart-gates')
    try {
        ready(f)
        assert.throws(
            () => f.call('ReEnterCultTrial', request),
            (e) => e.code === ErrorCode.NotInCultTrial,
        )
        f.call('EnterCultTrial', request)
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        const before = f.state()
        assert.throws(
            () => f.call('ReEnterCultTrial', { ...request, archive_id: 2 }),
            (e) => e.code === ErrorCode.ActivityGrowUpInvalidParam,
        )
        assert.deepEqual(f.state(), before)
        const encode = f.protocol.encode.bind(f.protocol)
        f.protocol.encode = (type, value) => {
            if (
                type === 'cs.CampaignInfo' &&
                value.dungeon_instance_id === before.cultTrial.dungeon_id &&
                value.waves === 0
            )
                throw Error('restart codec')
            return encode(type, value)
        }
        assert.throws(() => f.call('ReEnterCultTrial', request), /restart codec/)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), before)
        // The in-progress trial owns its frozen selection even if the
        // archive list available for new entries has since changed.
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growupArchive.archive = []
        })
        const restarted = f.call('ReEnterCultTrial', {})
        assert.equal(f.decode(restarted, 'CSProtoSyncArchiveGrowupData').data[0].archive[0].archive_id, 1)
        assert.equal(f.state().cultTrial.archive_id, 1)
        assert.deepEqual(f.state().cultTrial.archive, before.cultTrial.archive)
        assert.deepEqual(f.state().activities[60001].growupArchive.archive, [])
        assert.equal(f.state().cultTrial.instance_id, before.cultTrial.instance_id + 1)
    } finally {
        f.store.close()
    }
})
