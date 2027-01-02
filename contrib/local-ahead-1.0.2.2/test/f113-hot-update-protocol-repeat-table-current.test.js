import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { recordRepeatVictory, repeatTaskSnapshot } from '../src/repeat-event.js'
import { ActivityCatalog } from '../src/activities.js'
import { ErrorCode } from '../src/error-codes.js'

// The installed client is the authority for the hot-update catalogue. Its
// exported MsgGenCode.luac (sha256 013034cc... equals the upstream pre-68b952e3
// fingerprint), Home/Task descriptors and decrypted metadata (2133 types) have
// no CSProtoHomeDormInteract / CSProtoOneKeySkipDungeonTask / CSPrototTaskStuckSync.
// Adding the upstream entries would register messages this client cannot send.
test('hot-update protocol catalogue stays on the installed client baseline', () => {
    const config = configuration(),
        protocol = new Protocol(config.base)
    assert.equal(protocol.source.schemaDefinitions, 2133, 'decrypted client metadata type count')
    assert.equal(protocol.entries.length, 1015, 'registered local protocol entries')
    for (const [id, name] of [
        [6218, 'CSProtoHomeDormInteract'],
        [9886, 'CSProtoOneKeySkipDungeonTask'],
        [9887, 'CSPrototTaskStuckSync'],
    ]) {
        assert.equal(protocol.byId.has(id), false, `${name} is not in this client`)
        assert.equal(protocol.byName.has(name), false, `${name} is not in this client`)
    }
})

// Current GameActReDungeonStore.IsHaveTaskReward reads game_events_reward by
// event ID. 1.0.2.2 ships that shared table but no repeat_event_task, so a
// repeat task source must initialize from the shared table, settle through the
// same activity reward path as ActivityReward, and keep the old strict
// repeat-scope sources for conditions the shared resolver does not know.
function repeatTables(name) {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        now = () => 1800000000,
        eventId = 990001,
        dungeon = tables.get('dungeon').find((row) => row.groupId && row.id)
    tables.get('repeat_event_activity').push({ id: 1, gameEventsId: eventId, chapterGroup: 990, taskGroup: 990 })
    tables.get('game_events').push({ id: eventId, type: 100, condition: '', systemId: 0 })
    tables.get('game_events_reward').push(
        {
            id: 880001,
            groupId: eventId,
            finishCondition: '61014|990001|308',
            para: 1,
            reward: '10#1#100',
            rewardShow: '',
            dropId: '',
        },
        {
            id: 880002,
            groupId: eventId,
            finishCondition: '61014|990001|308',
            para: 1,
            reward: '10#1#200',
            rewardShow: '',
            dropId: '',
        },
        {
            id: 880003,
            groupId: eventId,
            finishCondition: `12017|${dungeon.groupId}|${dungeon.id}|3`,
            para: 3,
            reward: '10#1#300',
            rewardShow: '',
            dropId: '',
        },
        {
            id: 880005,
            groupId: eventId,
            finishCondition: '61014|990001|999',
            para: 1,
            reward: '10#1#500',
            rewardShow: '',
            dropId: '',
        },
    )
    const store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: now })
    let seq = 1
    const call = (name, data = {}, who = session) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(who, {
            id: entry.id,
            seq: seq++,
            payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
        })
    }
    const decode = (name, packets) => {
        const entry = protocol.byName.get('CSProto' + name)
        return protocol.decode(entry.rsp, packets.find((packet) => packet.id === entry.id).payload)
    }
    call('EnterGame', { open_id: name })
    store.transact(session.id, 0, (state) => {
        ;(state.taskRecords ??= []).push(
            { task_id: 106010, count: 1 },
            { task_id: 106013, count: 1 },
            { task_id: 106015, count: 1 },
        )
        state.player.basic_info.lv = 45
        state.activityTeachingCompleted = [308]
        state.storyCampaignClears = { [dungeon.id]: { count: 3 } }
        // No prepared system projection yet: activityUnlocked then uses the
        // documented existing condition (12045#106010#78), which the records
        // above satisfy. This does not bypass any production validation.
        delete state.systemUnlockProgress
    })
    const state = () => store.load(session.id).state,
        diamond = () => state().player.attr_infos.attrs.find((row) => row.attr_id === 1)?.attr_val ?? '0',
        snapshot = () => repeatTaskSnapshot(tables, state(), game.activities, now()).finished_task_data
    return { tables, protocol, store, session, game, state, call, decode, snapshot, diamond, eventId, dungeon }
}

test('repeat tasks initialize from game_events_reward and settle once across both reward entries', () => {
    const f = repeatTables('f113-repeat-table')
    try {
        // The client export has no repeat_event_task table at all.
        assert.throws(() => f.tables.get('repeat_event_task'), /repeat_event_task/)
        const rows = f.snapshot()
        assert.equal(rows.length, 4, 'all task rows come from the shared reward table')
        assert.equal(rows.find((row) => row.task_id === 880001).status, 1)
        assert.equal(rows.find((row) => row.task_id === 880001).value, 1, '61014 membership reports 0/1')
        assert.equal(rows.find((row) => row.task_id === 880005).status, 0)
        assert.equal(rows.find((row) => row.task_id === 880005).value, 0)
        assert.equal(rows.find((row) => row.task_id === 880003).status, 1)
        assert.equal(rows.find((row) => row.task_id === 880003).value, 3, 'old 12017 receipt source is preserved')

        const paid = f.decode('RepeatEventGetTaskReward', f.call('RepeatEventGetTaskReward', { u32s: [880001] }))
        assert(paid.rewards.length > 0)
        assert.equal(f.snapshot().find((row) => row.task_id === 880001).status, 2)
        const points = f.diamond()
        // The same row cannot be paid again through the ActivityReward entry.
        const again = f.decode(
            'ActivityReward',
            f.call('ActivityReward', { activity_id: f.eventId, reward_id_list: [880001] }),
        )
        assert.deepEqual(again.rewards, [])
        assert.equal(f.diamond(), points)

        // And a row first settled through ActivityReward is not paid by the repeat entry.
        const first = f.decode(
            'ActivityReward',
            f.call('ActivityReward', { activity_id: f.eventId, reward_id_list: [880002] }),
        )
        assert(first.rewards.length > 0)
        const twice = f.decode('RepeatEventGetTaskReward', f.call('RepeatEventGetTaskReward', { u32s: [880002] }))
        assert.deepEqual(twice.rewards, [])
        assert.equal(f.snapshot().filter((row) => row.status === 2).length, 2)
    } finally {
        f.store.close()
    }
})

test('an unsupported repeat task condition stays an explicit configuration error', () => {
    const f = repeatTables('f113-repeat-unsupported')
    try {
        f.tables.get('game_events_reward').push({
            id: 880004,
            groupId: f.eventId,
            finishCondition: '99999|1',
            para: 1,
            reward: '10#1#1',
            rewardShow: '',
            dropId: '',
        })
        const catalog = new ActivityCatalog(f.tables)
        assert.throws(
            () => repeatTaskSnapshot(f.tables, f.state(), catalog, 1800000000),
            (error) =>
                error.code === ErrorCode.RepeatEventLevelTaskConfigError &&
                /Unsupported repeat task condition/.test(error.message),
        )
    } finally {
        f.store.close()
    }
})

test('a 60010 repeat star condition reads the settlement formation snapshot', () => {
    const f = repeatTables('f113-repeat-star-alive')
    try {
        const dungeon = f.dungeon,
            level = { id: 990101, group: 990, normalDungeonId: dungeon.id, hardDungeonId: 0, isHardOpen: 0 }
        f.tables.get('repeat_event_level').push(level)
        dungeon.challenge = '60010#0#1'
        const run = {
            dungeon_id: dungeon.id,
            repeat_event: { activity: f.eventId, chapter: 990, level: level.id, mode: 1 },
            battle_start_time: 1799999900,
            end_time: 1800000000,
            squad_disabled_count: 0,
        }
        const alive = { ...run, repeat_event: { ...run.repeat_event } }
        recordRepeatVictory(f.tables, f.state(), alive)
        assert.equal(alive.star, 1)
        const disabled = { ...run, star: undefined, squad_disabled_count: 1, repeat_event: { ...run.repeat_event } }
        recordRepeatVictory(f.tables, f.state(), disabled)
        assert.equal(disabled.star, 0)
    } finally {
        f.store.close()
    }
})
