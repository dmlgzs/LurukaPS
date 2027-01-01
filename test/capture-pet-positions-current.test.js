import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture, CaptureError } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'

test('6572 login positions follow completed 6517 fragments, swaps and later profiles in receive order', (t) => {
    const f = petModelFixture('position-capture')
    t.after(() => f.store.close())
    const { game, tables, protocol } = f
    const first = f.owned(500001),
        second = f.owned(500297)
    const frames = f.call('EnterGame', { open_id: f.name }, {})
    const at = frames.findIndex((p) => p.id === 6517)
    const sync = protocol.decode(protocol.byId.get(6517).rsp, frames[at].payload)
    const a = sync.pet_infos.pets.find((p) => p.guid === first.guid)
    const b = sync.pet_infos.pets.find((p) => p.guid === second.guid)
    const move = (...positions) => game.packet(6572, { positions })
    const parse = (...parts) =>
        readCapture(
            protocol,
            officialCapture(protocol, [...frames.slice(0, at), ...parts, ...frames.slice(at + 1)]).join('\n'),
        )
    const restore = (capture) => captureState({ game, tables, capture, now: 1800000000, openId: 'position-copy' }).state
    const begin = game.packet(6517, { full_begin: true, pet_infos: { pets: [a] } })
    const end = game.packet(6517, { full_end: true, pet_infos: { pets: [b] } })
    const swap = move(
        { guid: a.guid, box_id: b.box_id },
        { guid: b.guid, box_id: a.box_id },
        { guid: '123', box_id: 105 },
    )
    const positions = (state) => state.pets.map((p) => [p.guid, p.box_id])
    const lines = officialCapture(protocol, [...frames.slice(0, at), begin, ...frames.slice(at + 1)])
    const tail = officialCapture(protocol, [end, swap], { entered: false }).slice(1, 3)
    const late = readCapture(protocol, [...lines, ...tail].join('\n'))
    assert.deepEqual(late.missing, [])
    assert.deepEqual(positions(restore(late)), [
        [a.guid, a.box_id],
        [b.guid, b.box_id],
    ])
    const incomplete = parse(begin)
    assert.ok(incomplete.missing.some((row) => row.data.includes('结束分包')))
    assert.deepEqual(positions(restore(parse(begin, swap, end))), [
        [a.guid, a.box_id],
        [b.guid, b.box_id],
    ])
    assert.deepEqual(positions(restore(parse(begin, end, swap))), [
        [a.guid, b.box_id],
        [b.guid, a.box_id],
    ])
    const later = game.packet(6517, { pet_infos: { pets: [{ ...a, box_id: 515 }] } })
    assert.deepEqual(positions(restore(parse(begin, end, swap, later))), [
        [a.guid, 515],
        [b.guid, a.box_id],
    ])
    assert.throws(() => restore(parse(begin, end, move({ guid: a.guid, box_id: b.box_id }))), CaptureError)
    const legacy = game.packet(6517, { pet_infos: { pets: [a, b] } })
    assert.deepEqual(positions(restore(parse(legacy))), [
        [a.guid, a.box_id],
        [b.guid, b.box_id],
    ])
})
