import assert from 'node:assert/strict'
import test from 'node:test'
import { grantRewards } from '../src/rewards.js'
import { fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { materialServerFixture } from './material-blueprint-current-fixture.js'

test('10705 material kills display per actor, credit bound pets once and sync only changed rows', () => {
    const f = materialServerFixture('material-kill-favor', { previousClears: [10202], layoutVersion: 5 })
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const configs = [500072, 500093, 500258]
    const pets = (s) => configs.map((id) => s.pets.find((p) => p.config_id === id))
    try {
        f.store.transact(f.state().player.basic_info.id, 1800000000, (s) => {
            const heroes = [199001, 108001]
            fundCurrentCombatActors(f.tables, s, { heroes })
            grantRewards(
                f.tables,
                s,
                configs.map((itemid) => ({ itemtype: 5, itemid, itemnum: 1 })),
            )
            const m = s.player.group_mgrs.find((m) => m.type === 1)
            const g = m.groups.find((g) => g.id === m.cur_group)
            g.heros = heroes.map((id, i) => {
                const hero = s.player.heros_info.heros.find((h) => h.conf_id === id)
                const pet = pets(s)[i]
                hero.pet_id = pet.guid
                pet.hero_id = hero.guid
                return { hero_id: hero.guid, pet_id: pet.guid }
            })
            g.control = g.heros[0].hero_id
            Object.assign(pets(s)[1], {
                daily_favor_count: 495,
                daily_favor_val: [{ source_type: 162, favor_val: 495 }],
                daily_favor_time: 1800000000,
            })
        })
        f.begin(10203)
        const stage = f.catalog.stages(10203, 'material').find((s) => s.type === 50)
        while (f.run().stage_index < stage.index) f.advance()
        const enemies = f.living(stage.row.id)
        assert.equal(enemies.length, 8)
        const before = f.state()
        const request = {
            base_time: '1800000000002',
            uint64_dic: [pets(before)[0].hero_id, ...enemies.map((e) => e.uuid)],
            battle_info: enemies.map((e, i) => ({
                hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -e.hp },
            })),
        }
        const hit = () => f.call('BattleInfoReduce', request)
        const encode = f.protocol.encode
        f.protocol.encode = function (name, data) {
            if (name === f.protocol.byId.get(6517).rsp) throw Error('favor-wire')
            return encode.call(this, name, data)
        }
        try {
            assert.throws(hit, /favor-wire/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(pets(f.state()), pets(before))
        assert.equal(f.living(stage.row.id).length, 8)
        const packets = hit()
        const rewards = read(packets, 10729)
        assert.deepEqual(
            rewards.map((r) => r.obj_id),
            enemies.map((e) => e.uuid),
        )
        for (const r of rewards) {
            const [item] = r.rewards.rewards
            assert.deepEqual(
                [r.reason, r.rewards.src, item.itemtype, item.itemid, item.itemnum, item.display_items[0].itemnum],
                [0, 79, 10, 5, 10, 10],
            )
        }
        const [first, second, other] = pets(f.state())
        assert.deepEqual([first.favor_lv, first.favor_val, first.daily_favor_count], [2, 30, 80])
        assert.deepEqual(first.daily_favor_val, [{ source_type: 160, favor_val: 80 }])
        assert.deepEqual([second.favor_val, second.daily_favor_count], [5, 500])
        assert.deepEqual(second.daily_favor_val, [
            { source_type: 162, favor_val: 495 },
            { source_type: 160, favor_val: 5 },
        ])
        assert.deepEqual(other, pets(before)[2])
        const sync = read(packets, 6517)
        assert.equal(sync.length, 1)
        assert.deepEqual(
            sync[0].pet_infos.pets.map((p) => p.guid),
            [first.guid, second.guid],
        )
        assert.ok(read(packets, 10006).some((p) => p.heros.some((h) => h.hero_guid === first.hero_id)))
        assert.equal(read(hit(), 10729).length, 0)
        assert.deepEqual(pets(f.state()), [first, second, other])
    } finally {
        f.close()
    }
})
