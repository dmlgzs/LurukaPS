import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'

test('world-chat all-saddles GM unlocks current definitions once and publishes usable mount state atomically', () => {
    const f = petModelFixture('solo-gm-all-saddles-current'),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        chat = (text) =>
            f.call('AddChat', { target: { chat_type: 2 }, type: 0, msg: Buffer.from(text).toString('base64') }),
        report = (packets) => {
            const packet = packets.find((packet) => f.protocol.byId.get(packet.id).name === 'CSProtoGMCommandsSync')
            assert(packet)
            return Buffer.from(decode(packet).result, 'base64').toString('utf8')
        }
    try {
        assert.deepEqual(f.state().mountSaddles, [])
        f.call('GMCommand', modelCommand('give', [5, 500297, 1]))
        const glider = f.state().pets.find((pet) => pet.config_id === 500297),
            ids = f.tables.get('mount_saddle').map((row) => row.id),
            before = f.state(),
            publisher = f.game.packet
        assert.equal(glider.roulette_pos, 0)
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoRideMountInfo') throw Error('injected-gm-saddle-sync')
                return publisher.call(this, name, data, ...args)
            }
            assert.throws(() => chat('/unlockallsaddles'), /injected-gm-saddle-sync/)
        } finally {
            f.game.packet = publisher
        }
        assert.deepEqual(f.state(), before, 'Unlocks, wheel, defaults and GM history roll back together')
        const packets = chat('/unlockallsaddles'),
            infoIndex = packets.findIndex((packet) => packet.id === 6565),
            info = decode(packets[infoIndex])
        assert.equal(new Set(f.state().mountSaddles).size, ids.length)
        assert.deepEqual(
            [...f.state().mountSaddles].sort((a, b) => a - b),
            [...ids].sort((a, b) => a - b),
        )
        assert.deepEqual(info.mount_saddlerys, f.state().mountSaddles)
        assert.equal(info.last_fly_ride_id, glider.guid)
        assert.deepEqual(info.pet_2_ids, [{ pet_id: 500297, pet_guids: [glider.guid] }])
        assert(infoIndex > packets.findIndex((packet) => packet.id === 6517))
        assert(infoIndex < packets.findIndex((packet) => packet.id === f.protocol.byName.get('CSProtoAddChat').id))
        assert.equal(report(packets), `Ensured ${ids.length} current mount saddles; added ${ids.length}`)
        assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM chat_messages').get().n, 0)
        assert.deepEqual(f.state().world.points, before.world.points)
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        assert.equal(f.state().pets.length, before.pets.length)

        const repeated = f.call('GMCommand', modelCommand('allsaddles', []))
        assert.equal(report(repeated), `Ensured ${ids.length} current mount saddles; added 0`)
        assert(!repeated.some((packet) => packet.id === 6565), 'A repeat does not resend unlock events')
        assert.equal(f.state().mountLastFlyRideId, glider.guid)
        assert.equal(f.state().mountSaddles.length, ids.length)
        const unchanged = f.state()
        assert.throws(() => chat('/unlockallsaddles 1'), /Usage:/)
        assert.deepEqual(f.state(), unchanged)
        assert(
            report(f.call('GMCommand', modelCommand('help', []))).includes(
                '/unlockallsaddles（/allsaddles）：补齐当前配置中的骑鞍。',
            ),
        )
    } finally {
        f.store.close()
    }
})
