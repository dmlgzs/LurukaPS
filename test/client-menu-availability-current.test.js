import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Store } from '../src/store.js'
import { Protocol } from '../src/protocol.js'
import { Game } from '../src/game.js'
import { group } from '../src/handlers/common.js'
import metadata from '../configs/client-menu-systems.json' with { type: 'json' }

test('current ready9871 closes only undefined native menu references and releases its own closure when a definition returns', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    const openId = 'client-menu-availability-current'
    let game = new Game(protocol, store, tables),
        session = {},
        sequence = 1
    const state = () => store.load(session.id).state
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: entry.id,
            seq: sequence++,
            payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
        })
    }
    const bans = (packets) =>
        packets
            .filter((packet) => packet.id === 9871)
            .flatMap((packet) => protocol.decode(protocol.byId.get(9871).rsp, packet.payload).syslist)
    const missing = [...new Set(metadata.references.map((row) => row.systemId))]
        .filter((id) => !tables.find('system_unlock', id))
        .sort((a, b) => a - b)
    // Current GetOnlySystemUnlock + GetSystemIsBan0601c640/644, with no guide
    // bypass active. This is a reference consumer, not execution of client IL.
    const consumer = { locks: new Set(), bans: new Set([42]), missingReads: [] }
    const isOpen = (id, definitions = tables) => {
        if (consumer.locks.has(id)) return false
        let current = id
        for (let depth = 0; current && depth <= 64; depth++) {
            if (consumer.bans.has(current)) return false
            const definition = definitions.find('system_unlock', current)
            if (!definition) {
                consumer.missingReads.push(current)
                return true
            }
            current = definition.upOneLevel
        }
        return true
    }
    const consume = (packets) => {
        for (const row of bans(packets)) row.status > 0 ? consumer.bans.add(row.sysId) : consumer.bans.delete(row.sysId)
    }
    try {
        store.login(openId, (id, account) => {
            const saved = seedPlayer(tables, id, account)
            delete saved.starterProfile // Trusted old-account all-open checkpoint.
            return saved
        })
        call('EnterGame', { open_id: openId })
        consumer.locks = new Set(state().player.basic_info.lock_system)
        assert(missing.includes(680) && missing.includes(1401))
        for (const id of missing) assert.equal(isOpen(id), true)
        assert.deepEqual(consumer.missingReads, missing)
        const grants = structuredClone(state().systemUnlockProgress),
            locks = [...state().player.basic_info.lock_system]
        assert.equal(isOpen(1), true)
        const s = state(),
            control = group(s).control
        call('StateUpdate', {
            move_msg: {
                map_id: s.world.map_id,
                move: [{ uuid: control, info: { pos: s.world.pos, angle: s.world.angle ?? 0 } }],
            },
        })
        const pending = store.pending.get(session.id),
            borrowed = structuredClone(pending.state)
        const before = state(),
            sql = store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
        const encode = protocol.encode
        let injected = false
        protocol.encode = function (name, value) {
            if (name === protocol.byId.get(9871).rsp) {
                injected = true
                throw Error('menu-ban-codec')
            }
            return encode.call(this, name, value)
        }
        try {
            assert.throws(() => call('MultiCampaignPlayerLoaded'), /menu-ban-codec/)
        } finally {
            protocol.encode = encode
        }
        assert(injected)
        assert.deepEqual(state(), before)
        assert.equal(store.pending.get(session.id), pending)
        assert.deepEqual(pending.state, borrowed)
        assert.deepEqual(store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id), sql)
        const ready = call('MultiCampaignPlayerLoaded')
        assert.deepEqual(
            bans(ready).map((row) => row.sysId),
            missing,
        )
        assert(bans(ready).every((row) => row.status === 1 && row.reason))
        consume(ready)
        consumer.missingReads = []
        for (const id of missing) assert.equal(isOpen(id), false)
        assert.deepEqual(consumer.missingReads, [])
        assert.equal(isOpen(1), true)
        assert(consumer.bans.has(42), 'an unrelated platform ban must stay untouched')
        assert.deepEqual(state().systemUnlockProgress, grants)
        assert.deepEqual(state().player.basic_info.lock_system, locks)
        consume(call('MultiCampaignPlayerLoaded'))
        assert.deepEqual(state().clientMenuAvailability.closed, missing)
        store.flushPending()
        // One private future-definition transition proves there is no fixed-ID
        // blacklist; no external table or real client data is modified.
        const future = new Tables(cfg.tables),
            rows = future.get('system_unlock')
        future.cache.set('system_unlock', [
            ...rows,
            {
                ...rows.find((row) => row.id === 1),
                id: 680,
                name: 'private returned menu definition',
                unlockCondi: '',
                upOneLevel: 0,
            },
        ])
        future.indices.delete('system_unlock')
        game = new Game(protocol, store, future)
        session = {}
        call('EnterGame', { open_id: openId, reconnect: true })
        consumer.locks = new Set(state().player.basic_info.lock_system)
        const returned = call('MultiCampaignPlayerLoaded')
        assert(bans(returned).some((row) => row.sysId === 680 && row.status === 0))
        assert(bans(returned).some((row) => row.sysId === 1401 && row.status === 1))
        consume(returned)
        assert.equal(isOpen(680, future), true)
        assert.equal(isOpen(1401, future), false)
        assert(consumer.bans.has(42))
        assert(!state().clientMenuAvailability.closed.includes(680))
    } finally {
        store.close()
    }
})
