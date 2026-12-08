import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { assertDungeonCooldownReset } from './dungeon-entry-cooldown-assertions.js'

test('fresh solo dungeon entry resets admitted team cooldowns by LOCAL policy while preserving energy and dungeon vitality reasons', () => {
    const f = materialServerFixture('dungeon-entry-battle-sync-current'),
        sql = () => f.store.db.prepare('SELECT account_id,revision,state FROM players').get(),
        snapshot = () => ({
            state: structuredClone(f.state()),
            pending: structuredClone([...f.store.pending]),
            sql: sql(),
        }),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        f.store.transact(sql().account_id, 0, (s) => {
            s.tasks = []
            s.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 }
            s.entrust.records[3] = {
                entrust_id: 3,
                entrust_star: 3,
                success_time: '1790000000',
                group_id: 1,
                difficulty_id: 0,
                entrust_start_bit: 7,
                first_reward_claimed: true,
            }
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500024, itemnum: 1 }])
        })
        const hero = f.state().player.heros_info.heros.find((h) => h.type === 1 && !h.trail),
            pet = f.state().pets[0]
        assert(
            !f
                .call('QuickChangeGroupInfo', { type: 1, id: 1, infos: [{ hero_guid: hero.guid, pet_guid: pet.guid }] })
                .some((p) => p.id === 10800),
            'ordinary formation/attribute refresh cannot reset cooldowns',
        )
        f.store.transact(sql().account_id, 0, (s) => {
            s.player.heros_info.battle_infos.find((r) => r.hero_id === hero.guid).sp = 75
        })
        const before = snapshot(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, value, ...args) {
                if (
                    type === f.protocol.byId.get(10009).rsp &&
                    value.infos?.some((row) => row.uuid === hero.guid && row.reason === 4)
                )
                    throw Error('dungeon-entry-vitals-codec')
                return encode.call(this, type, value, ...args)
            }
            assert.throws(() => f.call('EnterEntrust', { entrust_id: 4 }), /dungeon-entry-vitals-codec/)
            assert.deepEqual(snapshot(), before)
        } finally {
            f.protocol.encode = encode
        }
        try {
            f.protocol.encode = function (type, value, ...args) {
                if (type === f.protocol.byId.get(5008).rsp && value.heros_info?.battle_infos?.length)
                    throw Error('dungeon-entry-profile-codec')
                return encode.call(this, type, value, ...args)
            }
            assert.throws(() => f.call('EnterEntrust', { entrust_id: 4 }), /dungeon-entry-profile-codec/)
            assert.deepEqual(snapshot(), before, 'profile synchronization failure cannot admit or charge a dungeon')
        } finally {
            f.protocol.encode = encode
        }
        let cooldownPackets = 0
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10800).rsp && ++cooldownPackets === 3)
                    throw Error('dungeon-entry-cooldown-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('EnterEntrust', { entrust_id: 4 }), /dungeon-entry-cooldown-codec/)
            assert.equal(cooldownPackets, 3, 'fail the destination phase after both pre-entry actors and map encoding')
            assert.deepEqual(snapshot(), before)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('EnterEntrust', { entrust_id: 4 }),
            attributes = packets.filter((p) => p.id === 10006).flatMap((p) => decode(p).heros)
        assert.deepEqual(new Set(attributes.map((row) => row.hero_guid)), new Set([hero.guid, pet.guid]))
        const firstAttributes = packets.findIndex((p) => p.id === 10006),
            vitalsIndex = packets.findIndex(
                (p) => p.id === 10009 && decode(p).infos.some((r) => r.uuid === hero.guid && r.reason === 4),
            )
        assert(firstAttributes >= 0 && firstAttributes < vitalsIndex)
        assertDungeonCooldownReset(f.protocol, packets, [hero.guid, pet.guid], f.tables)
        const infos = decode(packets[vitalsIndex]).infos
        assert.equal(infos.find((r) => r.uuid === hero.guid).sp, 75, 'entry synchronization preserves hero energy')
        assert.equal(infos.find((r) => r.uuid === pet.guid).reason, 0)
        assert.equal(f.state().player.heros_info.battle_infos.find((r) => r.hero_id === hero.guid).sp, 75)
        assert(
            !f.call('MultiCampaignPlayerLoadFinish').some((p) => p.id === 10800),
            'loading retries cannot reset an in-progress cooldown',
        )
        const reconnected = f.login()
        assert(!reconnected.some((p) => p.id === 10800), 'reconnect does not invent a fresh-entry reset')
        // Full login can defer the world snapshot. Exercise the actual scene
        // recovery receiver instead of assuming EnterGame itself cuts a map.
        const recoveredScene = f.call('EnterDungeonScene', { scene_id: f.state().world.map_id }),
            reloadIndex = recoveredScene.findIndex((p) => p.id === 9103 && [49, 256].includes(decode(p).cmd))
        assert(
            reloadIndex >= 0 && recoveredScene.slice(reloadIndex + 1).some((p) => p.id === 9505),
            'legacy scene recovery retains manager restoration after scene selection',
        )
        assert(!recoveredScene.some((p) => p.id === 10800), 'scene recovery cannot reset in-progress cooldowns')
    } finally {
        f.close()
    }
})
