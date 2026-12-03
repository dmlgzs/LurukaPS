import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('current item wheel has eight slots while pet puzzle keeps nine, with a read-only legacy projection and durable selection', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'roulette-slots-current-')),
        file = path.join(directory, 'private.sqlite'),
        name = 'roulette-slots-current'
    let f = petModelFixture(name, file)
    const state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        wheel = (packets, type) => decode(packets.find((p) => p.id === 6563)).roulettes.find((r) => r.type === type),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        assert.equal(state().starterProfile.mode, 'normal')
        f.call('GMCommand', modelCommand('give', [5, 500024, 1]))
        for (const id of [1000001, 1000002]) {
            assert.equal(f.tables.find('common_item', id).rouletteType, 3)
            f.call('GMCommand', modelCommand('give', [3, id, 1]))
        }
        const pet = state().pets[0],
            petLayout = [...Array(8).fill('0'), pet.guid],
            itemLayout = [...Array(7).fill('0'), '1000002']
        assert(BigInt(pet.guid) > BigInt(Number.MAX_SAFE_INTEGER))
        const pets = f.call('SetRouletteItem', { type: 1, guid: petLayout, pos: 9 })
        assert.deepEqual(wheel(pets, 1), { type: 1, guid: petLayout, pos: 9 })
        const items = f.call('SetRouletteItem', { type: 3, guid: itemLayout, pos: 8 })
        assert.deepEqual(wheel(items, 3), { type: 3, guid: itemLayout, pos: 8 })
        assert(items.findIndex((p) => p.id === 6563) < items.findIndex((p) => p.id === 6564))
        const before = state(),
            saved = disk()
        assert.throws(() => f.call('SetRouletteItem', { type: 3, guid: [...itemLayout, '1000001'], pos: 9 }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(6563).rsp) throw new Error('roulette layout codec failure')
            return encode.call(this, type, value)
        }
        assert.throws(
            () => f.call('SetRouletteItem', { type: 3, guid: ['1000001'], pos: 1 }),
            /roulette layout codec failure/,
        )
        f.protocol.encode = encode
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        // Exact old server shape. A hidden slot is configuration metadata,
        // not permission to consume/remove its associated inventory item.
        const legacy = { type: 3, guid: [...itemLayout, '1000001'], pos: 9 }
        f.store.transact(f.session.id, 0, (s) => {
            s.roulettes[3] = structuredClone(legacy)
        })
        const inventory = structuredClone(state().player.sbag_infos)
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(state().roulettes[3], legacy, 'login projection preserves the original ninth slot in storage')
        assert.deepEqual(wheel(f.entryPackets, 3), { type: 3, guid: itemLayout, pos: 0 })
        assert.deepEqual(wheel(f.entryPackets, 1), { type: 1, guid: petLayout, pos: 9 })
        assert.deepEqual(state().player.sbag_infos, inventory)
        f.call('SetRouletteItem', { type: 3, guid: ['1000001'], pos: 1 })
        assert.deepEqual(state().roulettes[3], { type: 3, guid: ['1000001', ...Array(7).fill('0')], pos: 1 })
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(wheel(f.entryPackets, 3), state().roulettes[3])
        assert.deepEqual(state().roulettes[1], { type: 1, guid: petLayout, pos: 9 })
        assert.deepEqual(state().player.sbag_infos, inventory)
    } finally {
        f.store.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
