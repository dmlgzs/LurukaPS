import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'

test('current absolute layer change defaults an omitted scalar to zero, preserves source and rolls back rejected owner changes', () => {
    const f = petModelFixture('element-zero-layer-current'),
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        uid = String((BigInt(f.session.id) << 32n) | (60000n << 16n) | 25n)
    let hero, other
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [103002, 107002] })
            hero = s.player.heros_info.heros.find((h) => h.conf_id === 103002)
            other = s.player.heros_info.heros.find((h) => h.conf_id === 107002)
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [hero, other].map((h) => ({ hero_id: h.guid, pet_id: '0' }))
            group.control = hero.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const element = (op, buff, target = '1') => ({ op, tar_id: target, uniqueId: '2', ...(buff ? { buff } : {}) }),
            report = (...elements) =>
                f.call('BattleInfoReduce', {
                    base_time: '1800000000100',
                    uint64_dic: [hero.guid, uid, other.guid, '103002047'],
                    battle_info: elements.map((e) => ({ element_info: e })),
                }),
            current = () => state().combat.elements[uid],
            query = () => {
                const packets = f.call('RequestHeroElement', { u64s: [hero.guid] }),
                    schema = f.protocol.byName.get('CSProtoElementSync'),
                    packet = packets.find((p) => p.id === schema.id)
                assert(packet)
                assert(!packets.some((p) => p.id === 11113))
                assert(!f.protocol.decode(schema.rsp, packet.payload).add_elements.some((e) => e.element_guid === uid))
                return current() //11904 must not replay/revive ordinary client-reported layers
            }
        report(element(1, { cfg_id: 4, layer: 2, creator_id: '1', attacker_id: '1', executor_id: '1' }))
        assert.equal(current().buff.cfg_id, 103002047)
        report(element(3, { layer: 1 }))
        assert.equal(current().buff.layer, 1)
        f.store.transact(
            f.session.id,
            0,
            (s) => {
                s.zeroLayerPendingCheckpoint = true
            },
            { defer: true },
        )
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id)
        assert.throws(() => report(element(3, {}), element(3, { layer: 2 }, '3')), /another combat target/)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.equal(f.store.pending.get(f.session.id), pending)
        report(element(3, {}))
        assert.equal(current().buff.layer, 0, 'an omitted scalar is not an omitted absolute update')
        assert.equal(current().buff.cfg_id, 103002047)
        assert.equal(current().buff.creator_id, hero.guid)
        assert.equal(query().buff.layer, 0, 'the normal full query cannot resurrect the previous layer')
        report(element(3, { layer: 0 }))
        assert.equal(current().buff.layer, 0)
        report(element(2))
        assert.equal(current(), undefined)
        assert.equal(query(), undefined)
    } finally {
        f.store.close()
    }
})
