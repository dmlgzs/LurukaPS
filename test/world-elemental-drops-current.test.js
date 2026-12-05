import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('current elemental collection selects the configured success or ordinary drop once and rolls back failed rewards', () => {
    const f = petModelFixture('world-elemental-drops-current'),
        map = 100,
        rows = f.tables.get('worldmap_100').filter((r) => r.spawnerId === 11040 && !r.appearCond && !r.statusReward),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        packet = f.game.packet,
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        count = (id) => f.state().player.sbag_infos.items.reduce((sum, r) => sum + (r.itemid === id ? r.itemnum : 0), 0)
    let hero
    const approach = (row) => {
        const [x, y, z] = row.position.split('|').map((v) => Math.round(Number(v) * 100))
        f.call('StateUpdate', {
            move_msg: { map_id: map, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
        })
    }
    const request = (row, type) => ({
        objs: [{ obj: { obj_id: row.id, complete: true }, interact_type: 2, drop_type: type, element_id: 600002006 }],
    })
    try {
        assert(rows.length >= 3)
        f.store.transact(f.session.id, 1800000000, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: map, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1)
        hero = manager.groups.find((r) => r.id === manager.cur_group).control
        const source = f.tables.find('world_item', f.tables.find('world_spawner', 11040).resourceId),
            rule = f.tables.find('world_breakable_overwrite', source.overwriteId),
            dropByType = new Map(rule.elementReward.split('|').map((r) => r.split('#').map(Number)))
        assert.equal(rule.breakableType, 1)
        const special = f.tables.get('drop').find((r) => r.dropId === dropByType.get(1)),
            ordinary = f.tables.get('drop').find((r) => r.dropId === dropByType.get(2)),
            initial = [count(special.itemId), count(ordinary.itemId)]
        approach(rows[0])
        const result = f.call('WorldObjInteract', request(rows[0], 1)),
            reward = decode(result.find((p) => p.id === f.protocol.byName.get('CSProtoWorldObjInteract').id)).objs[0]
        assert.deepEqual(reward.drop_ids, [dropByType.get(1)])
        assert.equal(count(special.itemId), initial[0] + 1)
        assert.equal(f.state().worldMaterialCollectionProgress.count, 1)
        assert.equal(count(ordinary.itemId), initial[1], 'the ordinary collecting directory is not an extra reward')
        f.call('WorldObjInteract', request(rows[0], 2))
        assert.equal(f.state().worldMaterialCollectionProgress.count, 1)
        assert.equal(count(special.itemId), initial[0] + 1)
        assert.equal(count(ordinary.itemId), initial[1])
        approach(rows[1])
        const before = f.state(),
            saved = disk()
        assert.throws(
            () => f.call('WorldObjInteract', request(rows[1], 3)),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), saved)
        f.game.packet = function (name, value, ...rest) {
            if (name === f.protocol.byName.get('CSProtoWorldObjInteract').id) throw Error('elemental-reward-codec')
            return packet.call(this, name, value, ...rest)
        }
        assert.throws(() => f.call('WorldObjInteract', request(rows[1], 2)), /elemental-reward-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), saved)
        f.game.packet = packet
        const normal = f.call('WorldObjInteract', request(rows[1], 2)),
            normalReward = decode(normal.find((p) => p.id === f.protocol.byName.get('CSProtoWorldObjInteract').id))
                .objs[0]
        assert.deepEqual(normalReward.drop_ids, [dropByType.get(2)])
        assert.equal(count(ordinary.itemId), initial[1] + 1)
        assert.equal(f.state().worldMaterialCollectionProgress.count, 2)
        assert.equal(count(special.itemId), initial[0] + 1)
        const receipt = f.state().worldObjects[`${map}:${rows[1].id}`].claims.elemental_drop_v1
        assert.equal(receipt.drop_id, dropByType.get(2))
        assert.equal(receipt.overwrite_id, source.overwriteId)
        approach(rows[2])
        f.call('WorldObjInteract', request(rows[2], 0))
        assert.equal(count(ordinary.itemId), initial[1] + 2, 'zero retains the existing ordinary tool path')
        assert.equal(f.state().worldMaterialCollectionProgress.count, 3)
        assert.equal(f.state().worldObjects[`${map}:${rows[2].id}`].claims.elemental_drop_v1, undefined)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(f.state().worldObjects[`${map}:${rows[1].id}`].claims.elemental_drop_v1, receipt)
        assert.equal(count(ordinary.itemId), initial[1] + 2)
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
