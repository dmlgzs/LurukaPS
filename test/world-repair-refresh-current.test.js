import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { grantRewards } from '../src/rewards.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

test('current bridge repair keeps hidden untimed props out of the client expiry queue using its real receipt time', () => {
    const f = petModelFixture('world-repair-refresh-current'),
        source = new WorldObjectCatalog(f.tables).object(100, 902630),
        request = { repair_id: 10110, obj_id: source.row.id },
        mapEntry = f.protocol.byName.get('CSProtoWorldMapSync'),
        repairEntry = f.protocol.byName.get('CSProtoWorldCommonRepair'),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        objects = (frames) => decode(frames.find((p) => p.id === mapEntry.id)).map_info.objs,
        stock = () => f.state().player.sbag_infos.items.find((row) => row.itemid === 300000).itemnum,
        packet = f.game.packet,
        check = (rows, time) => {
            const hidden = rows.filter((row) => !row.active)
            assert.equal(hidden.length, 4)
            for (const row of hidden) {
                const declared = new WorldObjectCatalog(f.tables).object(100, row.obj_id)
                assert.notEqual(declared.spawner.objectType, 51, 'these props are not in the native local refresh mask')
                assert.equal(declared.spawner.spawnerReborn, '')
                // Current0602891c: the parser adds10 to next_time, then queues
                // inactive data if that value is greater than interaction time.
                const nextRefreshTime = (row.next_time ?? 0) + 10
                assert.equal(nextRefreshTime > (row.time ?? 0), false, 'hidden repaired props must not enter expiry')
                assert.equal(row.time, time)
                assert.equal(row.next_time, 0)
            }
        }
    try {
        assert.equal(f.tables.find('common_world_repair', request.repair_id).cost, '3#300000#20')
        f.store.transact(f.session.id, 0, (s) => {
            // Controlled visible repair site with actual materials. No quest
            // completion or repair receipt is prefilled in this protocol test.
            qualifyCurrentCombatWorld(f.tables, s)
            s.world.map_id = 100
            s.world.pos = source.pos
            s.player.sbag_infos.items = []
            grantRewards(f.tables, s, [{ itemtype: 3, itemid: 300000, itemnum: 40 }])
        })
        const before = f.state()
        let intercepted = false
        f.game.packet = function (id, ...args) {
            if (id === mapEntry.name || id === mapEntry.id) {
                intercepted = true
                throw new Error('repair state encoding failed')
            }
            return packet.call(this, id, ...args)
        }
        assert.throws(() => f.call('WorldCommonRepair', request), /repair state encoding failed/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        f.game.packet = packet
        const first = f.call('WorldCommonRepair', request),
            saved = f.state().worldObjects['100:902630'],
            receipt = structuredClone(saved.claims.repair)
        assert.equal(stock(), 20)
        assert.equal(receipt.id, request.repair_id)
        assert.equal(decode(first.find((p) => p.id === repairEntry.id)).obj.complete, true)
        check(objects(first), receipt.time)
        f.store.transact(f.session.id, 0, (s) => {
            // Earlier saves retained the trustworthy repair receipt but omitted
            // these presentation timestamps. Do not create a new repair fact.
            for (const row of objects(first)) {
                delete s.worldObjects[`100:${row.obj_id}`].time
                delete s.worldObjects[`100:${row.obj_id}`].next_time
            }
        })
        const repeat = f.call('WorldCommonRepair', request)
        check(objects(repeat), receipt.time)
        assert.equal(stock(), 20)
        assert.deepEqual(f.state().worldObjects['100:902630'].claims.repair, receipt)
        assert.deepEqual(decode(repeat.find((p) => p.id === repairEntry.id)).rewards.rewards, [])
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
