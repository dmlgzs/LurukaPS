import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { gridAnchor } from '../src/home-grid.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'
import { grantRebornDoorLevelRewards } from '../src/reborn-door-level-rewards.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

test('6105 applies elemental storage once per placed wedge and level drops use the expanded capacity', () => {
    const f = petModelFixture('element-storage-current')
    const { protocol, tables, session, store, call } = f
    const decode = (packets, id) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const place = (x, guid) =>
        call('BuildLocate', {
            build_id: 80011,
            guid,
            locate: { block_id: 101, anchor: gridAnchor(x, -25), direction: 0 },
        })
    const pack = tables.find('enemy_pack', 300032)
    const drops = new WorldObjectCatalog(tables)
    const grant = () => {
        let result
        store.transact(session.id, 0, (state) => {
            result = grantRebornDoorLevelRewards({ tables, state, randomInt: () => 0 }, pack, 1, drops)
        })
        return result.granted.reduce((sum, r) => sum + r.itemnum, 0)
    }
    const wind = (attrs) => attrs.find((a) => a.attr_id === 703)
    const balance = () => wind(f.state().player.attr_infos.attrs)
    const encode = protocol.encode
    try {
        call('EnterHome')
        store.transact(session.id, 0, (state) => {
            grantRewards(tables, state, [
                { itemtype: 13, itemid: 80011, itemnum: 2 },
                { itemtype: 10, itemid: 703, itemnum: 6000 },
            ])
        })
        assert.equal(grant(), 0)
        assert.equal(balance().extra_limit ?? '0', '0')
        const first = place(-50)
        const guid = decode(first, 6105).guid
        const attrs = decode(first, 5008).attr_infos.attrs
        assert(first.findIndex((p) => p.id === 5008) < first.findIndex((p) => p.id === 6105))
        assert.deepEqual(
            attrs
                .filter((r) => r.extra_limit === '1000')
                .map((r) => r.attr_id)
                .sort((a, b) => a - b),
            [700, 701, 702, 703, 704, 705, 706, 707, 708],
        )
        assert.equal(wind(attrs).attr_val, '6000')
        assert.equal(grant(), 5)
        place(-55, guid)
        assert.equal(balance().extra_limit, '1000')
        assert.throws(() => call('BuildUnlocate', { guid }), { code: ErrorCode.HomeBuildCannotUnlocate })
        protocol.encode = function (type, ...args) {
            if (type === protocol.byId.get(6105).rsp) throw Error('wedge-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => place(-50), /wedge-codec/)
        protocol.encode = encode
        assert.equal(balance().extra_limit, '1000')
        place(-50)
        assert.equal(balance().extra_limit, '2000')
        store.transact(session.id, 0, (state) => {
            for (const row of state.player.attr_infos.attrs) delete row.extra_limit
            wind(state.player.attr_infos.attrs).attr_val = '7998'
        })
        const next = {}
        const login = call('EnterGame', { open_id: f.name }, next)
        assert.equal(wind(decode(login, 5001).data.attr_infos.attrs).extra_limit, '2000')
        assert.equal(grant(), 2)
        assert.equal(balance().attr_val, '8000')
        assert.equal(grant(), 0)
        store.transact(session.id, 0, (state) =>
            grantRewards(tables, state, [{ itemtype: 10, itemid: 703, itemnum: 5 }]),
        )
        assert.equal(balance().attr_val, '8005')
        assert.equal(grant(), 0)
        assert.equal(balance().attr_val, '8005')
    } finally {
        protocol.encode = encode
        store.close()
    }
})
