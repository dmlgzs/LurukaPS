import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('queued11873 can replace on a full field, publishes one batch and does not consume before readiness', () => {
    const f = npc501Fixture('duel-queued-replace-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        const run = () => f.state().combat.npcDuel,
            enemies = Object.values(run().actors).filter((a) => a.camp === 2),
            request = (actor, replacement = '0') =>
                f.call('PVEEnemySummonReq', {
                    pet_guid: actor.uuid,
                    replace_kibo_guid: replacement,
                    pos: run().positions.enemySummon.pos,
                    angle: run().positions.enemySummon.angle,
                })
        for (const actor of enemies.slice(1, 3)) {
            f.advance(15000)
            f.tick()
            request(actor)
        }
        assert.equal(enemies.filter((a) => run().in_fight[a.uuid]).length, 3)
        request(enemies[3], enemies[0].uuid)
        assert(run().npc_queue[enemies[3].uuid])
        assert(!run().in_fight[enemies[3].uuid])
        f.advance(15000)
        const before = structuredClone(f.state()),
            sql = f.sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11811).rsp) throw Error('queued-replace-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.tick(), /queued-replace-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.tick(),
            changes = f.decode(packets, 'SCProtoKiboInFightChange')
        assert.equal(changes.length, 1)
        assert.deepEqual(
            changes[0].changes.map((p) => [p.kibo_guid, p.in_fight]),
            [
                [enemies[3].uuid, true],
                [enemies[0].uuid, false],
            ],
        )
        assert.equal(enemies.filter((a) => run().in_fight[a.uuid]).length, 3)
        assert.equal(Object.keys(run().npc_queue).length, 0)
        assert.equal(f.decode(f.tick(), 'SCProtoKiboInFightChange').length, 0)
        // A target that returned before the queued request becomes affordable
        // cancels that intent instead of replacing an unrelated card later.
        request(enemies[4], enemies[1].uuid)
        f.store.transact(f.session.id, 0, (state) => {
            delete state.combat.npcDuel.in_fight[enemies[1].uuid]
        })
        f.advance(17)
        f.tick()
        assert.equal(Object.keys(run().npc_queue).length, 0)
        assert(!run().in_fight[enemies[4].uuid])
    } finally {
        f.close()
    }
})
