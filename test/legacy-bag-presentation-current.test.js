import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'

test('current bag presentation omits unavailable common definitions without deleting assets and preserves valid grant rollback', async () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        account = 'legacy-bag-presentation-current',
        unavailable = { itemid: 403001, itemnum: 7, itemtype: 3, guid: '999999', deadtime: 0 },
        game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0 }),
        session = {}
    let seq = 1
    const call = (name, data = {}, who = session) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(who, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        decode = (frame) => protocol.decode(protocol.byId.get(frame.id).rsp, frame.payload),
        encode = protocol.encode,
        give = { command: Buffer.from('give 3 310001 2').toString('base64') }
    try {
        assert(!tables.find('common_item', unavailable.itemid))
        assert(tables.find('common_item', 310001))
        store.login(account, (id, openId) => {
            const saved = seedPlayer(tables, id, openId)
            // Valid retained stack identity seen in old accounts. No real save
            // is copied or edited, and no retired definition is synthesized.
            saved.player.sbag_infos.items.push({ ...unavailable })
            return saved
        })
        const initial = call('EnterGame', { open_id: account }),
            login = initial.find((frame) => frame.id === protocol.byName.get('CSProtoEnterGame').id)
        assert(!decode(login).data.sbag_infos.items.some((row) => row.itemid === unavailable.itemid))
        assert.deepEqual(
            state().player.sbag_infos.items.find((row) => row.itemid === unavailable.itemid),
            unavailable,
        )
        const before = state(),
            disk = sql(),
            sync = protocol.byName.get('CSProtoSyncPlayerData')
        protocol.encode = function (type, ...args) {
            if (type === sync.rsp) throw Error('legacy-bag-projection-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('GMCommand', give), /legacy-bag-projection-codec/)
        protocol.encode = encode
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        const granted = call('GMCommand', give),
            update = granted.find((frame) => frame.id === sync.id && decode(frame).sbag_infos)
        assert(update)
        const items = decode(update).sbag_infos.items
        assert(items.some((row) => row.itemid === 310001 && row.itemnum === 2))
        assert(!items.some((row) => row.itemid === unavailable.itemid))
        assert.deepEqual(
            state().player.sbag_infos.items.find((row) => row.itemid === unavailable.itemid),
            unavailable,
        )
        const cold = call('EnterGame', { open_id: account }, {})
        assert(
            !decode(
                cold.find((frame) => frame.id === protocol.byName.get('CSProtoEnterGame').id),
            ).data.sbag_infos.items.some((row) => row.itemid === unavailable.itemid),
        )
        assert.deepEqual(
            state().player.sbag_infos.items.find((row) => row.itemid === unavailable.itemid),
            unavailable,
        )

        // Pure output checks retain existing currency205 projection and strict
        // schema validation. They are not extra runtime scenarios.
        assert.throws(
            () => game.packet('CSProtoSyncPlayerData', { sbag_infos: { items: [{ ...unavailable, bogus: 1 }] } }),
            /Unknown field/,
        )
        const { playerDataWire } = await import('../src/player-data-wire.js')
        const { projectCurrentBag } = await import('../src/current-bag-presentation.js')
        const player = {
                sbag_infos: { items: [{ ...unavailable }] },
                attr_infos: { attrs: [{ attr_id: 205, attr_val: '10' }] },
            },
            original = structuredClone(player),
            projected = playerDataWire('cs.PlayerData', player, { tables, protocol })
        assert.deepEqual(projected.sbag_infos.items, [])
        assert.deepEqual(projected.attr_infos.attrs, [])
        assert.deepEqual(player, original)
        const removals = {
            sbag_infos: {
                items: [
                    { ...unavailable, itemnum: 0 },
                    { guid: '999998', itemnum: 0 },
                    { itemtype: 10, itemid: 901, itemnum: 1, guid: '999997' },
                ],
            },
        }
        assert.strictEqual(projectCurrentBag(tables, removals, protocol), removals)
        const restored = new Tables(tables.dir)
        restored.cache.set('common_item', [
            ...tables.get('common_item'),
            { ...tables.find('common_item', 310001), id: unavailable.itemid },
        ])
        assert.strictEqual(projectCurrentBag(restored, player, protocol), player, 'a current definition wins again')
        const invalid = new Tables(tables.dir)
        invalid.cache.set('common_item', [])
        assert.throws(() => projectCurrentBag(invalid, player, protocol), /catalogue/)
    } finally {
        protocol.encode = encode
        store.close()
    }
})
