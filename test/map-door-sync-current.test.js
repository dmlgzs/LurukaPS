import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { optimizeSyncPackets } from '../src/sync-delta.js'

test('current9126 door upsert and deletion merge survive identical reopening repeated closes and codec fallback', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        entry = protocol.byName.get('CSProtoWorldMapMarkListSync'),
        portal = tables.find('worldmap_100', 201170),
        birth = tables.find('world_borthpos', Number(portal.interactOverrideParams.split('#')[1])),
        row = {
            door_obj_id: portal.id,
            scene_id: birth.cityId,
            monster_spawned: false,
            world_level: 1,
            door_map_id: portal.cityId,
        },
        session = { id: 1 },
        client = new Map(),
        packet = (value) => ({ id: entry.id, payload: protocol.encode(entry.rsp, value) }),
        consume = (packets) => {
            for (const message of packets) {
                const value = protocol.decode(entry.rsp, message.payload)
                // Current MapStore.SyncMarkInfos0601bfb9 applies rows first,
                // then deletes by door_obj_id. Empty lists never clear it.
                for (const item of value.active_door_scene ?? [])
                    if (item.door_obj_id) client.set(item.door_obj_id, item)
                for (const id of value.del_active_door_scene_list ?? []) client.delete(id)
            }
            return packets
        },
        send = (value) => consume(optimizeSyncPackets(protocol, session, [packet(value)])),
        open = { active_door_scene: [row] },
        close = { del_active_door_scene_list: [row.door_obj_id] }
    assert.equal(entry.id, 9126)
    assert.equal(tables.find('world_spawner', portal.spawnerId).objectType, 601)
    assert.equal(birth.cityId, 5001)
    assert.equal(send(open).length, 1)
    assert.equal(client.get(row.door_obj_id).scene_id, birth.cityId)
    assert.deepEqual(send(open), [], 'An unchanged active row remains suppressible')
    assert.equal(send(close).length, 1)
    assert.equal(client.size, 0)
    assert.equal(send(open).length, 1, 'An identical activation must be sent again after deletion')
    assert.equal(client.size, 1)
    assert.equal(send(close).length, 1, 'A deletion is an event, not an already-sent scalar value')
    assert.equal(client.size, 0)
    send({ ...open, ...close })
    assert.equal(client.size, 0, 'Current client deletion wins over an upsert in the same packet')
    assert.equal(send(open).length, 1)
    assert.equal(client.size, 1)
    const borrowed = session.syncCache.get('mark.doors'),
        original = [...borrowed],
        raw = packet(close),
        encode = protocol.encode,
        warn = console.warn
    let intercepted = false
    try {
        protocol.encode = function (name, value, ...rest) {
            if (name === entry.rsp) {
                intercepted = true
                throw Error('door delta codec')
            }
            return encode.call(this, name, value, ...rest)
        }
        console.warn = () => {}
        const fallback = optimizeSyncPackets(protocol, session, [raw])
        assert(intercepted)
        assert.strictEqual(fallback[0], raw, 'Optional optimization failure keeps the original encoded packet')
        consume(fallback)
        assert.equal(client.size, 0)
        assert.deepEqual([...borrowed], original, 'Failed drafts never mutate the borrowed cache')
        assert.equal(session.syncCache.size, 0)
    } finally {
        protocol.encode = encode
        console.warn = warn
    }
    assert.equal(send(open).length, 1)
    assert.equal(client.get(row.door_obj_id).scene_id, 5001)
})
