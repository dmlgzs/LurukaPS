import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { syncBattle } from '../src/battle.js'

// Exact local subflow from current ReviveComponent0602a058/57: the reason2
// list is collected ONLY at status4, then consumed by the9118 callback.
// This models packet-driven entry to phase5, not Unity animation completion.
function clientRevivePhase(f, packets, formation) {
    const battleId = f.protocol.byName.get('CSProtoObjBattleInfoSync').id,
        ackId = f.protocol.byName.get('CSProtoWorldMapPlayerRevive').id,
        schema = f.protocol.byName.get('CSProtoObjBattleInfoSync').rsp
    let status = 4,
        pending = []
    for (const packet of packets) {
        if (packet.id === battleId && status === 4)
            pending = f.protocol
                .decode(schema, packet.payload)
                .infos.filter((r) => r.reason === 2)
                .map((r) => r.uuid)
        if (packet.id === ackId) {
            status = 0
            if (pending.some((id) => formation.has(id))) status = 5
        }
    }
    return status
}

test('current9118 sends revival identities before ACK so the native subflow enters phase5 without altering task progress', () => {
    const f = petModelFixture('world-revive-task-lifecycle-current')
    try {
        let ids
        f.store.transact(f.session.id, 0, (s) => {
            const owned = new Set(s.player.heros_info.heros.map((h) => h.conf_id)),
                choices = f.tables
                    .get('hero')
                    .filter((h) => h.isUsable === 1 && !owned.has(h.id))
                    .slice(0, 2)
            grantRewards(
                f.tables,
                s,
                choices.map((h) => ({ itemtype: 1, itemid: h.id, itemnum: 1 })),
            )
            ids = [
                s.player.group_mgrs.find((m) => m.type === 1).groups[0].heros[0].hero_id,
                ...choices.map((h) => s.player.heros_info.heros.find((x) => x.conf_id === h.id).guid),
            ]
        })
        f.call('QuickChangeGroupInfo', { type: 1, id: 1, infos: ids.map((id) => ({ hero_guid: id, pet_guid: '0' })) })
        f.store.transact(f.session.id, 0, (s) => {
            // A real, already accepted all-dead checkpoint. No chapter replay,
            // invented kill, position, task event or completion is introduced.
            for (const id of ids) {
                const saved = s.player.heros_info.battle_infos.find((r) => r.hero_id === id)
                assert(saved)
                Object.assign(saved, { hp: 0, sp: 0, alive_state: 1 })
            }
        })
        const before = f.state(),
            sql = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            encode = f.protocol.encode,
            life = f.protocol.byName.get('CSProtoObjBattleInfoSync'),
            ack = f.protocol.byName.get('CSProtoWorldMapPlayerRevive')
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === life.rsp) throw Error('world-revival-life-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('WorldMapPlayerRevive'), /world-revival-life-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                sql,
            )
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('WorldMapPlayerRevive'),
            index = packets.findIndex((p) => p.id === life.id),
            acknowledgment = packets.findIndex((p) => p.id === ack.id),
            data = f.protocol.decode(life.rsp, packets[index].payload),
            formation = new Set(ids)
        assert.equal(ack.id, 9118)
        assert(index >= 0 && index < acknowledgment)
        for (const id of ids) {
            const revived = data.infos.find((r) => r.uuid === id)
            assert(revived.hp > 0)
            assert.equal(revived.alive_state, 0)
            assert.equal(revived.reason, 2)
        }
        assert.equal(clientRevivePhase(f, packets, formation), 5)
        const wrongReason = packets.map((p) =>
            p.id === life.id
                ? {
                      ...p,
                      payload: f.protocol.encode(life.rsp, { infos: data.infos.map((r) => ({ ...r, reason: 1 })) }),
                  }
                : p,
        )
        assert.equal(clientRevivePhase(f, wrongReason, formation), 0, 'ordinary HP refresh skips the revive procedure')
        const wrongOrder = packets.filter((p) => p.id !== life.id).concat(packets[index])
        assert.equal(clientRevivePhase(f, wrongOrder, formation), 0, 'reason2 after the callback is ignored')
        const after = f.state()
        assert.deepEqual(after.tasks, before.tasks)
        assert.deepEqual(after.taskRecords, before.taskRecords)
        assert.deepEqual(after.world, before.world)
        assert.deepEqual(after.player.group_mgrs, before.player.group_mgrs)
        const ordinary = []
        syncBattle({
            tables: f.tables,
            state: structuredClone(after),
            push: (name, data) => ordinary.push({ name, data }),
        })
        assert(ordinary.find((p) => p.name === 'CSProtoObjBattleInfoSync').data.infos.every((r) => r.reason === 1))
    } finally {
        f.store.close()
    }
})
