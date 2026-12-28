import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { savedRow } from './helpers/committed-player.js'

function fixture(name) {
    const f = achievementFixture(name)
    f.store.transact(f.session.id, 0, (s) => {
        qualifyCurrentCombatWorld(f.tables, s)
        fundCurrentCombatActors(f.tables, s, { heroes: [199001, 108001] })
    })
    const id = f.session.id,
        disk = () => savedRow(f.store, id)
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

test('summon lifecycle keeps receipts isolated on encode failure, retry and flush', (t) => {
    const { store, protocol, id, uuid, call, disk, state, start } = fixture('combat-summon-notice')
    t.after(() => store.close())
    const request = (n) => ({
        unit_id: uuid,
        summon_info: {
            unit_id: String((17n << 56n) | (BigInt(n) << 32n) | BigInt(id)),
            config_id: 0,
            summon_type: 3,
            skill_id: 10101004,
        },
        verify_info: { battle_index: String(n) },
    })
    const create = (n) => call('CreateSummon', request(n))
    create(1)
    store.flushPending()
    start()
    const old = disk(),
        encode = protocol.encode
    let fail = protocol.byName.get('SCProtoCreateSummon').rsp
    protocol.encode = function (type, ...args) {
        if (type === fail) throw Error('notice codec')
        return encode.call(this, type, ...args)
    }
    assert.throws(() => create(2), /notice codec/)
    assert(!state().combat.summonRequests['2'])
    fail = null
    create(2)
    create(2)
    const unit_id = request(2).summon_info.unit_id,
        remove = () => call('RemoveSummon', { unit_id, op: 0 })
    fail = protocol.byName.get('CSProtoRemoveSummonSync').rsp
    assert.throws(remove, /notice codec/)
    assert(state().combat.summons[unit_id])
    assert(!state().combat.summonRequests['2'].removed)
    protocol.encode = encode
    remove()
    assert.equal(disk().revision, old.revision)
    assert(!state().combat.summons[unit_id])
    store.flushPending()
    assert.equal(JSON.parse(disk().state).combat.summonRequests['2'].removed, true)
})
