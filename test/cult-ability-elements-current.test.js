import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'

test('9201 applies current ability effects to the player, retires before CutWorld and restores after it without duplicates', () => {
    const f = permanentFixture('cult-ability-elements')
    const messages = (packets) =>
        packets.filter((p) => p.id === 9201).map((p) => f.protocol.decode(f.protocol.byId.get(9201).rsp, p.payload))
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(1, 90)
        const before = f.state(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(9201).rsp) throw Error('ability-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.call('GetTrialGroup', { u32: 60001 }), /ability-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'allocation, effects and preparation roll back together')
        const preview = messages(f.call('GetTrialGroup', { u32: 60001 }))
        assert.equal(preview.length, 1)
        assert.deepEqual(preview[0].elements.map((e) => e.element_conf_id).sort(), [16001023, 16001027, 16001031])
        assert(
            preview[0].elements.every(
                (e) => e.executor_id === String(f.session.id) && e.number_layers === 1 && e.attacker_id === '0',
            ),
        )
        assert.equal(preview[0].force_sync, false)
        assert.equal(
            messages(f.call('GetTrialGroup', { u32: 60001 })).length,
            0,
            'UI query does not stack player elements',
        )
        const enter = { activity_id: 60001, trial_id: 101 },
            packets = f.call('EnterCultTrial', enter),
            transfers = messages(packets)
        assert.equal(transfers.length, 2)
        assert.equal(transfers[0].elements.length, 0)
        assert.deepEqual(transfers[0].del_elements, preview[0].elements)
        assert.deepEqual(
            transfers[1].elements.map((e) => e.element_conf_id),
            preview[0].elements.map((e) => e.element_conf_id),
        )
        const mapId = f.protocol.byName.get('CSProtoWorldMapSync').id
        assert(packets.findIndex((p) => p.id === 9201) < packets.findIndex((p) => p.id === mapId))
        assert(packets.findLastIndex((p) => p.id === 9201) > packets.findIndex((p) => p.id === mapId))
        assert(
            new Set([...transfers[0].del_elements, ...transfers[1].elements].map((e) => e.element_temp_id)).size === 6,
        )
        const recovered = messages(f.call('EnterCultTrial', enter))
        assert.equal(recovered.length, 2, 'same-scene reconstruction removes then reinstalls only its owned set')
        assert(recovered.every((m) => !m.force_sync))
        const exit = messages(f.call('WorldPoint', { point_id: 0 }))
        assert.equal(exit.length, 1)
        assert.equal(exit[0].elements.length, 0)
        assert.equal(exit[0].del_elements.length, 3)
        assert.equal(f.state().cultAbilityElements, undefined)
        assert.equal(f.state().world.map_id, 101001)
    } finally {
        f.store.close()
    }
})
