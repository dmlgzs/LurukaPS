import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'

test('normal login supplies the current home-center ranch cache before level5 without opening ranch operations', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        ranches = new Map()
    let sequence = 1
    const call = (name, data = {}, target = session) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(target, {
            id: entry.id,
            seq: sequence++,
            payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
        })
    }
    const consume = (packets) => {
        for (const packet of packets.filter((p) => p.id === 6102)) {
            const payload = protocol.decode(protocol.byId.get(6102).rsp, packet.payload)
            for (const build of payload.home_builds ?? [])
                if (build.build_type === 53) ranches.set(build.ranch_pet_work_info.block_id, build.ranch_pet_work_info)
        }
    }
    try {
        const first = call('EnterGame', { open_id: 'home-center-ranch-current' })
        consume(first)
        const block = tables.get('home_block').find((row) => row.blockType === 2)
        assert.equal(block.id, 201)
        assert.equal(block.unlockCondi, '2004|5')
        const state = () => store.load(session.id).state
        assert.equal(state().player.basic_info.lv, 1)
        // PageHomeCenter.RefreshRanchDropReward directly indexes this dictionary
        // even while system171 is locked; missing metadata throws before rendering.
        assert(ranches.has(block.id), 'native direct dictionary lookup must be valid before the first page open')
        const original = structuredClone(state().home.ranches[block.id])
        assert.deepEqual(ranches.get(block.id).stores, [])
        assert.deepEqual(ranches.get(block.id).product_pets, [])
        assert.equal(original.lv, 1)
        assert(state().player.basic_info.lock_system.includes(171))
        // Explicit location-only checkpoint to reach the original block guard.
        store.transact(session.id, 0, (s) => {
            s.world.map_id = Number(tables.get('game').find((row) => row.title === 'HOME_ID').value)
        })
        assert.throws(
            () => call('RanchGetStoreReward', { u32: block.id }),
            (error) => error.code === ErrorCode.HomeRanchSysLock,
        )
        assert.deepEqual(state().home.ranches[block.id], original)
        store.transact(session.id, 0, (s) => {
            s.player.basic_info.lv = 5
        })
        consume(call('GetRechargePopupData'))
        assert.equal(state().home.ranches[block.id].guid, original.guid)
        assert.deepEqual(state().home.ranches[block.id].stores, [])
        assert(
            state().player.basic_info.lock_system.includes(171),
            'the separate level15/story management gate stays locked',
        )
        consume(call('EnterGame', { open_id: 'home-center-ranch-current' }, {}))
        assert.equal(state().home.ranches[block.id].guid, original.guid)
        assert.equal(ranches.size, 1)
    } finally {
        store.close()
    }
})
