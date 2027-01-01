import test from 'node:test'
import assert from 'node:assert/strict'
import { activityUnlocked } from '../src/activity-access.js'
import { achievementFixture } from './achievement-fixture.js'

test('10400 resolves current activity conditions against world maps and permanent abyss progress', () => {
    const tables = {
        get: () => [{ exploreMap: 1, sceneId: 101, unlockCondition: '2554#101#1' }],
        find: (name, id) =>
            name === 'world_city'
                ? { WorldMapUnlock: '2004#20||2007#106023' }
                : name === 'abbys_level' && id === 10007
                  ? { mode: 1 }
                  : undefined,
    }
    const state = { player: { basic_info: { lv: 20 } } }
    const open = (row) => activityUnlocked(row, state, tables, () => true)
    const area = { id: 230001, condition: '2004#25', conditionS: '2554#101#1' }
    assert.equal(open(area), true)
    assert.equal(open({ id: 230001, condition: area.condition }), false)
    state.player.basic_info.lv = 19
    assert.equal(open(area), false)
    const abyss = { id: 70003, conditionS: '13111#10007' }
    assert.equal(open(abyss), false)
    state.abyss = { modes: { 1: { levels: { 10007: { passed: true } } } } }
    assert.equal(open(abyss), true)
})

test('10431 uses the new quick condition separately from the standard entry gate', (t) => {
    const f = achievementFixture('quick-condition-current', ':memory:', {
        prepareTables(tables) {
            const events = tables
                .get('game_events')
                .map((row) =>
                    row.id === 60002
                        ? { ...row, conditionS: row.condition, quickUnlockS: row.quickUnlock, quickUnlock: '' }
                        : row,
                )
            tables.cache.set('game_events', events)
        },
    })
    t.after(() => f.store.close())
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = [106010, 106015].map((task_id) => ({ task_id, count: 1, time: 1 }))
    })
    // Prepare system 34 from the completed-task snapshot on a real login.
    const session = {}
    const call = (id, data) =>
        f.game.dispatch(session, { id, seq: id, payload: f.protocol.encode(f.protocol.byId.get(id).req, data) })
    call(5001, { open_id: 'quick-condition-current' })
    const packets = call(10431, { u32: 60002 })
    assert.ok(packets.some((p) => p.id === 10431))
    assert.equal(f.state().activities[60002].quick_unlock_status, 1)
    assert(!f.state().taskRecords.some((row) => row.task_id === 102035))
})
