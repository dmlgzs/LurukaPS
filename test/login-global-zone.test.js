import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'

test('5001 optional global display zone keeps the local player ID and omits the default field', (t) => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    t.after(() => store.close())
    const enter = (globalZoneId) => {
        const game = new Game(protocol, store, tables, { globalZoneId })
        const entry = protocol.byId.get(5001)
        const packets = game.dispatch(
            {},
            { id: 5001, seq: 1, payload: protocol.encode(entry.req, { open_id: 'display-zone' }) },
        )
        return protocol.decode(entry.rsp, packets.find((p) => p.id === 5001).payload)
    }
    const base = enter()
    assert(!Object.hasOwn(base, 'global_zone_id'))
    const next = enter(4294967294)
    assert.equal(next.global_zone_id, 4294967294)
    assert.equal(next.player_id, base.player_id)
    assert.equal(next.data.basic_info.id, base.player_id)
    const display = (BigInt(next.global_zone_id) << 32n) | BigInt(next.player_id)
    assert.equal(BigInt.asUintN(32, display), BigInt(base.player_id))
    assert.throws(() => enter(4294967296), /Invalid global zone ID/)
})
