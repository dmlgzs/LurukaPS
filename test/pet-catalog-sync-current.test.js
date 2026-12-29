import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { optimizeSyncPackets, prepareSyncPackets, finishPreparedSync } from '../src/sync-delta.js'

const protocol = new Protocol(configuration().base)
const entry = protocol.byName.get('CSProtoPetInfoSync')
const packet = (record_pets, pet_infos = {}) => ({
    id: entry.id,
    payload: protocol.encode(entry.rsp, { record_pets, pet_infos }),
})
const read = (p) => protocol.decode(entry.rsp, p.payload)

test('6517 sends only newly recorded species until relog, retaining pending first-get flags and real deletion rows', () => {
    const session = { id: 1 }
    const history = [500001, 500002],
        fresh = 500035,
        other = 500399
    const send = (value, name = 'CSProtoCatchPet') => optimizeSyncPackets(protocol, session, [value], name).map(read)
    const flags = new Map()
    // catalogAction.lua uses 3 for a known species and 1 until the first page runs.
    function consume({ record_pets }, initial = false) {
        for (const id of record_pets) {
            if (initial || flags.get(id) === 1) flags.set(id, 3)
            else if (!flags.has(id)) flags.set(id, 1)
        }
    }
    consume(send(packet(history), 'CSProtoEnterGame')[0], true)
    const caught = send(packet([...history, fresh], { pets: [{ guid: '42', config_id: fresh }] }))[0]
    assert.deepEqual(caught.record_pets, [fresh])
    consume(caught)
    const next = send(packet([...history, fresh, other], { pets: [{ guid: '43', config_id: other }] }))[0]
    assert.deepEqual(next.record_pets, [other])
    consume(next)
    const gone = send(packet([...history, fresh, other], { guid: ['43'] }), 'CSProtoDelPet')[0]
    assert.deepEqual(gone.pet_infos.guid, ['43'])
    assert.deepEqual(gone.record_pets, [])
    consume(gone)
    assert.equal(flags.get(fresh), 1)
    assert.deepEqual(send(packet([other, fresh, ...history])), [])
    // A discarded preparation must not publish the new species to the session.
    const trial = packet([...history, fresh, other, 500003])
    prepareSyncPackets(protocol, session, [trial], 'CSProtoRankUpPet')
    const retry = prepareSyncPackets(protocol, session, [trial], 'CSProtoRankUpPet')
    assert.deepEqual(read(finishPreparedSync(protocol, session, retry, true)[0]).record_pets, [500003])
    assert.deepEqual(send(trial), [])
    const relog = send(trial, 'CSProtoEnterGame')[0]
    assert.deepEqual(relog.record_pets, [...history, fresh, other, 500003])
    consume(relog, true)
    assert.equal(flags.get(fresh), 3)
})
