import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'

test('current battle vitals do not treat empty formation slots as heroes of every unbound pet', () => {
    const f = petModelFixture('pet-vitals-empty-slot-current'),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        infos = (packets) => packets.filter((packet) => packet.id === 10009).flatMap((packet) => decode(packet).infos)
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        const bound = f.owned(500001),
            unbound = f.owned(500023),
            manager = activeFormationManager(f.state()),
            group = manager.groups.find((entry) => entry.id === manager.cur_group),
            hero = group.control
        assert(
            group.heros.some((slot) => slot.hero_id === '0'),
            'Current party has an empty hero slot',
        )
        f.call('WearPet', { hero_guid: hero, pet_guid: bound.guid })
        assert.equal(f.state().pets.find((p) => p.guid === bound.guid).hero_id, hero)
        assert.equal(f.state().pets.find((p) => p.guid === unbound.guid).hero_id, '0')
        const packets = f.call('GMCommand', modelCommand('heal', [])),
            rows = infos(packets)
        assert.equal(
            rows.filter((row) => row.uuid === bound.guid).length,
            1,
            'The actual bound pet remains synchronized',
        )
        assert(!rows.some((row) => row.uuid === unbound.guid), 'Empty slots must not admit unbound pet vitals')
        assert(
            rows.some((row) => row.uuid === hero && row.hp > 0),
            'Hero HP synchronization is preserved',
        )
        const attrs = packets.filter((packet) => packet.id === 10006).flatMap((packet) => decode(packet).heros)
        assert(
            attrs.some((row) => row.hero_guid === unbound.guid),
            'The complete attribute catalogue remains available',
        )
        const reconnected = {},
            restored = f.call('EnterGame', { open_id: f.name }, reconnected),
            resumed = infos(restored)
        assert(resumed.some((row) => row.uuid === bound.guid))
        assert(!resumed.some((row) => row.uuid === unbound.guid), 'Reconnect uses the same active binding rule')
        f.call('WearPet', { hero_guid: hero, pet_guid: '0' }, reconnected)
        const removed = infos(f.call('GMCommand', modelCommand('heal', []), reconnected))
        assert(!removed.some((row) => row.uuid === bound.guid || row.uuid === unbound.guid))
    } finally {
        f.store.close()
    }
})
