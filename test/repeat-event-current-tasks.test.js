import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { recordRepeatVictory, repeatTaskSnapshot } from '../src/repeat-event.js'

test('current repeat tasks use shared activity rewards and cannot be paid twice through10507 and ActivityReward', () => {
    const f = petModelFixture('hot-update-repeat-tasks'),
        p = f.protocol,
        event = f.tables.get('repeat_event_activity')[0],
        rewards = f.tables.get('game_events_reward').filter((r) => r.groupId === event.gameEventsId),
        chapter = f.tables.get('repeat_event_chapter').find((r) => r.group === event.chapterGroup),
        levels = f.tables.get('repeat_event_level').filter((r) => r.group === chapter.levelGroup),
        read = (name, frames) => {
            const entry = p.byName.get('CSProto' + name),
                frame = frames.find((r) => r.id === entry.id)
            assert(frame, name)
            return p.decode(entry.rsp, frame.payload)
        },
        snapshot = () => repeatTaskSnapshot(f.tables, f.state(), f.game.activities, 1800000000).finished_task_data,
        points = () => f.state().player.attr_infos.attrs.find((r) => r.attr_id === 10011)?.attr_val ?? '0'
    const encode = p.encode.bind(p)
    try {
        assert(event && rewards.length > 0)
        assert.equal(snapshot().length, rewards.length)
        assert(snapshot().every((r) => r.value === 0 && r.status === 0))
        const configured = f.tables.find('game_events', event.gameEventsId),
            required = Number(configured.condition.split('#')[1])
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            ;(s.taskRecords ??= []).push({ task_id: required, count: 1, time: 1 })
            const systemTask = Number(f.tables.find('system_unlock', 34).unlockCondi.split('#')[1])
            if (systemTask !== required) s.taskRecords.push({ task_id: systemTask, count: 1, time: 1 })
            // A trusted committed-victory component checkpoint isolates the
            // new task source; this does not claim a complete battle replay.
            for (const [index, level] of levels.slice(0, 2).entries()) {
                const run = {
                    kind: 'repeat',
                    dungeon_id: level.normalDungeonId,
                    entrust_id: level.normalDungeonId,
                    instance_id: index + 1,
                    battle_complete: true,
                    battle_start_time: 1799999999,
                    end_time: 1800000000,
                    hero_deaths: 0,
                    repeat_event: { activity: event.gameEventsId, chapter: chapter.id, level: level.id, mode: 1 },
                }
                recordRepeatVictory(f.tables, s, run, { freshRepeatVictory: true })
                assert.equal(run.star, 3)
            }
        })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(snapshot().find((r) => r.task_id === rewards[0].id).status, 1)
        const before = structuredClone(f.state()),
            priorPoints = BigInt(points()),
            replyType = p.byName.get('CSProtoRepeatEventGetTaskReward').rsp
        p.encode = (type, value) => {
            if (type === replyType) throw Error('repeat-current-codec')
            return encode(type, value)
        }
        assert.throws(() => f.call('RepeatEventGetTaskReward', { u32s: [rewards[0].id] }), /repeat-current-codec/)
        p.encode = encode
        assert.deepEqual(f.state(), before)
        const out = f.call('RepeatEventGetTaskReward', { u32s: [rewards[0].id] }),
            paid = read('RepeatEventGetTaskReward', out)
        assert(paid.rewards.length > 0)
        assert(BigInt(points()) > priorPoints)
        assert.equal(snapshot().find((r) => r.task_id === rewards[0].id).status, 2)
        const once = points()
        assert.deepEqual(
            read(
                'ActivityReward',
                f.call('ActivityReward', { activity_id: event.gameEventsId, reward_id_list: [rewards[0].id] }),
            ).rewards,
            [],
        )
        assert.equal(points(), once)
        assert(
            read(
                'ActivityReward',
                f.call('ActivityReward', { activity_id: event.gameEventsId, reward_id_list: [rewards[1].id] }),
            ).rewards.length > 0,
        )
        const twice = points()
        assert.deepEqual(
            read('RepeatEventGetTaskReward', f.call('RepeatEventGetTaskReward', { u32s: [rewards[1].id] })).rewards,
            [],
        )
        assert.equal(points(), twice)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(snapshot().filter((r) => r.status === 2).length, 2)
    } finally {
        p.encode = encode
        f.store.close()
    }
})
