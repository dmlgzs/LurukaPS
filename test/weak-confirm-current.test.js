import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { serverBreakDue } from '../src/combat-break.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'

test('10801 only holds a 9160 monster with a live delay effect and releases once', () => {
    const f = achievementFixture('weak-confirm', ':memory:', { storeOptions: { layoutVersion: 5 } })
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        const packets = f.call('ClientCreateMonster', { map_id: 100, cli_seq: 1, obj_id: 4500075 })
        const [guid, other] = decode(packets.find((p) => p.id === 9160)).uid
        const hero = f.state().player.heros_info.heros[0].guid
        let seq = 0
        function element(unique, cfg, target = guid) {
            const info = {
                op: cfg ? 1 : 2,
                tar_id: '2',
                uniqueId: '3',
                verify_info: { source_type: 1, source_id: '1', op_time: '0', battle_index: String(500 + seq) },
            }
            if (cfg)
                info.buff = {
                    cfg_id: 4,
                    attacker_id: '1',
                    executor_id: '2',
                    source_id: '1',
                    creator_id: '1',
                    begin_time: '0',
                    from_type: 1,
                    from_params: 19900101,
                }
            return f.call('BattleInfoReduce', {
                base_time: String(1800000000100 + seq++),
                uint64_dic: [hero, target, String(unique), String(cfg ?? 1)],
                battle_info: [{ element_info: info }],
            })
        }
        const states = (packets) =>
            packets
                .filter((p) => p.id === 10797)
                .flatMap((p) =>
                    decode(p)
                        .infos.filter((i) => i.tarId === guid)
                        .map((i) => i.val.weak_state),
                )
        // Inject two real tag-205 effects in an isolated encounter, not a claim about its AI.
        element(202, 400070150)
        element(203, 400070151)
        assert.deepEqual(states(element(204, 400070531)), [5])
        const confirm = () => f.call('WeakStateConfirm', { guid, enter: false, element_uid: '202' })
        assert.deepEqual(states(confirm()), [])
        assert.equal(f.state().combat.serverBreaks[guid].pending.confirmed, '202')
        assert.deepEqual(states(confirm()), [])
        assert.deepEqual(states(f.call('WeakStateConfirm', { guid, enter: true })), [])
        assert.deepEqual(states(element(202)), [])
        const pending = structuredClone(f.state())
        assert.equal(serverBreakDue(pending, 1800000005100), false)
        pending.worldObjectAoi.connection_hash = '0'.repeat(64)
        assert.equal(serverBreakDue(pending, 1800000005100), true)
        assert.deepEqual(states(element(203)), [1])
        assert.deepEqual(states(confirm()), [])
        assert.equal(f.state().combat.serverBreaks[guid].weak_state, 1)
        // Re-admit the second slot via the original creation path.
        f.call('TryCreateWorldObj', { objs: [other] })
        element(205, 400070150, other)
        element(206, 400070531, other)
        assert.equal(f.state().combat.serverBreaks[other].weak_state, 1)
    } finally {
        f.store.close()
    }
})
