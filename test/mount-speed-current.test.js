import test from 'node:test'
import assert from 'node:assert/strict'
import { mountLifecycleFixture, mountProtocol as protocol } from './mount-lifecycle-fixture.js'

function speed(packets, guid) {
    const packet = packets.find((p) => p.id === 10006)
    assert(packet)
    assert(packets.indexOf(packet) < packets.findIndex((p) => p.id === 9103))
    assert(packets.indexOf(packet) < packets.findIndex((p) => p.id === 9117))
    const { heros } = protocol.decode(protocol.byId.get(10006).rsp, packet.payload)
    assert.equal(heros.length, 1)
    assert.equal(heros[0].hero_guid, guid)
    assert.deepEqual(
        heros[0].modules.map((m) => m.module_type),
        [6],
    )
    return Object.fromEntries(
        heros[0].modules[0].sub_modules[0].attrs.attrs.map((a) => [a.attr_id, Number(a.attr_val)]),
    )
}

test('9117 publishes only the current mount speed before each fresh ride, including an identical remount', () => {
    const f = mountLifecycleFixture('speed-module-remount')
    try {
        f.call('GMCommands', { cmds: [{ command: Buffer.from('give 5 500297 1').toString('base64') }] })
        const guid = f.guid(500297)
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(
                s.pets.find((p) => p.guid === guid),
                { speed: 10000, satiety_val: 59 },
            )
        })
        const expected = { 35: 34999, 36: 42000 }
        assert.deepEqual(speed(f.mount(guid), guid), expected)
        assert(!f.mount(guid).some((p) => p.id === 10006))
        assert(!f.leave().some((p) => p.id === 10006))
        assert.deepEqual(speed(f.mount(guid), guid), expected)
    } finally {
        f.store.close()
    }
})
