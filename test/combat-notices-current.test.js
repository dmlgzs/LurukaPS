import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'

function fixture(name) {
    const f = achievementFixture(name)
    f.store.transact(f.session.id, 0, (s) => {
        qualifyCurrentCombatWorld(f.tables, s)
        fundCurrentCombatActors(f.tables, s, { heroes: [199001, 108001] })
    })
    const id = f.session.id,
        disk = () => f.store.playerById.get(id)
    const start = () => f.store.transact(id, 0, () => {}, { defer: true })
    // Complete initial achievement and social sync before timing a routine notice.
    const s = f.state(),
        m = s.player.group_mgrs.find((x) => x.type === 1)
    const uuid = m.groups.find((x) => x.id === m.cur_group).heros[0].hero_id
    f.call('SwitchGroupControlEnd', { uuid })
    f.call('SwitchGroupControlEnd', { uuid })
    f.store.transact(id, 0, (s) => {
        delete s.world.control_ready
    })
    start()
    return { ...f, id, start, disk, uuid }
}
test('control notice joins pending solo combat, rolls back failures and flushes the legacy world field', (t) => {
    const { store, id, uuid, call, disk, state } = fixture('combat-control-notice')
    t.after(() => store.close())
    const old = disk(),
        pending = store.pending.get(id)
    assert.throws(() => call('SwitchGroupControlEnd', { uuid: '1' }), /not in active group/)
    assert.equal(store.pending.get(id), pending)
    call('SwitchGroupControlEnd', { uuid })
    assert.equal(state().world.control_ready, uuid)
    assert.deepEqual(disk(), old)
    store.flushPending()
    assert.equal(JSON.parse(disk().state).world.control_ready, uuid)
})
