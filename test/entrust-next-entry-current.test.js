import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { createCustomOrnaments } from '../src/ornaments.js'
import { currentMapFormation } from '../src/current-map-member.js'

function equipmentFixture(t, name) {
    const f = materialServerFixture(name)
    t.after(() => f.close())
    const { account_id } = f.store.db.prepare('SELECT account_id FROM players').get()
    // Small isolated limit exercises the real inventory count without a large save.
    const limit = f.tables.get('game').find((row) => row.title === 'BAG_LIMIT_ACCESSORY')
    const previous = limit.value
    t.after(() => {
        limit.value = previous
    })
    limit.value = '1'
    const fill = (settled = false) =>
        f.store.transact(account_id, 0, (s) => {
            createCustomOrnaments(f.tables, s, 50017, 1, () => 0)
            if (settled) Object.assign(s.entrust.run, { status: 3, battle_complete: true, chest_claimed: true })
        })
    return { f, fill }
}

test('9974 checks the chest before spending, then permits a full-bag replay after payment', (t) => {
    const { f, fill } = equipmentFixture(t, 'solo-claim-full')
    f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    f.begin(30803)
    f.win()
    fill()
    const before = structuredClone(f.state()),
        stamina = f.stamina()
    const claim = () =>
        f.reply('StaminaBoxGet', f.call('StaminaBoxGet', { box_id: f.chest().id, times: 1 })).reward.rewards
    assert.throws(claim, { code: ErrorCode.OrnamentBagFull })
    assert.deepEqual(f.state(), before)
    const limit = f.tables.get('game').find((row) => row.title === 'BAG_LIMIT_ACCESSORY')
    limit.value = '2'
    assert(claim().some((r) => r.itemtype === 15))
    assert(f.state().ornaments.length >= 2)
    assert.deepEqual(claim(), [])
    assert.equal(f.stamina(), stamina - f.tables.find('dungeon_material', 30803).stamina)
})

test('9510 stake training shares the crisis table but never enters a paid challenge', (t) => {
    const f = materialServerFixture('solo-training-route')
    t.after(() => f.close())
    const row = { id: 80101, dungeonId: 7000, dungeontype: 2, difficulty: 7, difftype: 1 }
    const get = f.tables.get.bind(f.tables),
        find = f.tables.find.bind(f.tables)
    const rows = [...get('dungeon_crisiscrusade'), row]
    f.tables.get = (name, ...args) => (name === 'dungeon_crisiscrusade' ? rows : get(name, ...args))
    f.tables.find = (name, id, ...args) =>
        name === 'dungeon_crisiscrusade' && id === row.id
            ? row
            : name === 'dungeon' && id === 7000
              ? { id: 7000, dungeonType: 1 }
              : find(name, id, ...args)
    const before = structuredClone(f.state())
    assert.throws(() => f.call('MultiCampaignCreate', { dungeon_id: 7000, scene_type: 12 }), {
        code: ErrorCode.FunctionClosed,
    })
    assert.deepEqual(f.state(), before)
})

test('9510 grid crisis entry checks equipment space before switching maps', (t) => {
    const { f, fill } = equipmentFixture(t, 'grid-crisis-full')
    f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    fill()
    const before = structuredClone(f.state())
    const start = () => f.call('MultiCampaignCreate', { dungeon_id: 3000, scene_type: 12 })
    assert.throws(start, { code: ErrorCode.OrnamentBagFull })
    assert.deepEqual(f.state(), before)
    const dungeon = f.tables.find('dungeon', 3000)
    const old = dungeon.checkBagLimit
    try {
        dungeon.checkBagLimit = 0
        start()
        assert.equal(f.run().kind, 'crisis')
    } finally {
        if (old === undefined) delete dungeon.checkBagLimit
        else dungeon.checkBagLimit = old
    }
})

test('9510 checks equipment capacity only for the equipment tab before changing the map', (t) => {
    const { f, fill } = equipmentFixture(t, 'solo-entry-full')
    fill()
    const before = structuredClone(f.state())
    assert.throws(() => f.begin(30101), { code: ErrorCode.OrnamentBagFull })
    assert.deepEqual(f.state(), before)
    f.begin(10101)
    assert.equal(f.run().entrust_id, 10101)
})

test('11850 protects a settled equipment run when its last free slot has been filled', (t) => {
    const { f, fill } = equipmentFixture(t, 'solo-restart-full')
    f.begin(30101)
    fill(true)
    const before = structuredClone(f.state())
    assert.throws(() => f.call('MultiCampaignRestart'), { code: ErrorCode.OrnamentBagFull })
    assert.deepEqual(f.state(), before)
})

test('9514 moves a paid solo commission victory to the next table entry without9503 and preserves the original return world', () => {
    const f = materialServerFixture('entrust-next-entry-current'),
        row = () => f.store.db.prepare('SELECT account_id,revision,state FROM players').get(),
        snapshot = () => ({
            state: structuredClone(f.state()),
            pending: structuredClone([...f.store.pending]),
            sql: row(),
        })
    try {
        f.store.transact(row().account_id, 0, (s) => {
            // Prior1-3 is an explicit unlock qualification. The tested1-4
            // victory/reward is produced by the real stage and damage handlers.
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
        })
        const originalWorld = structuredClone(f.state().world)
        f.call('EnterEntrust', { entrust_id: 4 })
        const entering = snapshot()
        assert.throws(() => f.call('EnterEntrust', { entrust_id: 4 }), { code: ErrorCode.InDungeon })
        assert.deepEqual(snapshot(), entering, 'an active battle cannot be replaced')
        f.call('MultiCampaignPlayerLoadFinish')
        for (let n = 0; !f.run().battle_complete && n < 12; n++) {
            const stage = f.catalog.stages(4).find((r) => r.index === f.run().stage_index)
            assert(stage)
            if (stage.type === 13) f.interact(stage.row.id)
            else {
                assert.equal(stage.type, 50)
                const frames = f.hurt(stage.row.id)
                if (f.run().battle_complete) {
                    const sync = frames.find((p) => p.id === 11880)
                    assert(sync)
                    const reward = f.protocol
                        .decode(f.protocol.byId.get(11880).rsp, sync.payload)
                        .journey_target.find((t) => t.target_id === 5040102)
                    assert.equal(reward.target_reward_status, 1)
                    assert.equal(f.state().achievements.entries[5050018].value, 2)
                }
            }
        }
        assert.equal(f.run().battle_complete, true)
        assert.equal(f.run().status, 3)
        const unpaid = snapshot()
        assert.throws(() => f.call('EnterEntrust', { entrust_id: 5 }), { code: ErrorCode.InDungeon })
        assert.deepEqual(snapshot(), unpaid, 'selecting a new entry cannot silently discard an unpaid box')
        const box = f.catalog.chest(4)
        const opened = f.call('StaminaBoxGet', { box_id: box.id, times: 1 })
        assert.equal(f.run().chest_claimed, true)
        assert.ok(!opened.some((p) => [9505, 9516, 9590, 11055].includes(p.id)))
        assert.equal(opened.filter((p) => p.id === 5008).length, 1)
        const closed = opened.find((p) => p.id === 9002)
        assert.equal(f.protocol.decode(f.protocol.byId.get(9002).rsp, closed.payload).boxes[0].finish_time, 0)
        assert.deepEqual(
            opened
                .filter((p) => p.id === 9103)
                .flatMap((p) =>
                    f.protocol
                        .decode(f.protocol.byId.get(9103).rsp, p.payload)
                        .map_info.objs.map((o) => [o.obj_id, o.complete]),
                ),
            [[box.worldmapid, true]],
        )
        // A settled victory with a simultaneous party wipe can enter 9514
        // without ever visiting the ordinary quit handler.
        const ids = new Set(currentMapFormation(f.state()).heroes.map((h) => h.guid))
        assert(ids.size)
        f.store.transact(row().account_id, 0, (state) => {
            for (const v of state.player.heros_info.battle_infos)
                if (ids.has(v.hero_id)) Object.assign(v, { hp: 0, alive_state: 1 })
        })
        const paid = snapshot(),
            old = structuredClone(f.run()),
            encode = f.protocol.encode,
            schema = f.protocol.byName.get('CSProtoEnterEntrust').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === schema) throw Error('next-entrust-entry-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('EnterEntrust', { entrust_id: 5 }), /next-entrust-entry-codec/)
            assert.deepEqual(
                snapshot(),
                paid,
                'failed publication retains the settled run, rewards and instance sequence',
            )
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('EnterEntrust', { entrust_id: 5 })
        assert(packets.some((p) => p.id === 9514))
        for (const id of ids) {
            const v = f.state().player.heros_info.battle_infos.find((r) => r.hero_id === id)
            assert(v.hp > 0 && v.alive_state === 0)
        }
        assert.equal(f.run().entrust_id, 5)
        assert.equal(f.run().status, 2)
        assert.equal(f.run().instance_id, old.instance_id + 1)
        assert.equal(f.run().chest_claimed, undefined)
        assert.equal(f.state().world.map_id, f.catalog.get(5).scene.id)
        assert.deepEqual(f.run().return_world, old.return_world)
        assert.equal(f.run().return_world.map_id, originalWorld.map_id)
        assert.deepEqual(f.state().entrust.records[4], paid.state.entrust.records[4])
        assert.deepEqual(f.state().player.sbag_infos, paid.state.player.sbag_infos)
        assert.deepEqual(
            f.state().player.attr_infos,
            paid.state.player.attr_infos,
            'entry cannot charge or award the old box again',
        )
        const active = snapshot()
        assert.throws(() => f.call('EnterEntrust', { entrust_id: 5 }), { code: ErrorCode.InDungeon })
        assert.deepEqual(snapshot(), active)
    } finally {
        f.close()
    }
})
