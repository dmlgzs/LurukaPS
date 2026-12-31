import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { EntrustCatalog, ensureEntrustSceneObjects } from '../src/entrust.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { parseRewards } from '../src/rewards.js'
import { staminaChestExperience } from '../src/stamina-chest-experience.js'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

const tables = new Tables(configuration().tables),
    catalog = new EntrustCatalog(tables)
test('9974 and 9979 reject the exact deadline and reject unsupported shares without spending', () => {
    const f = materialServerFixture('material-chest-boundary-current', { layoutVersion: 5 })
    try {
        f.begin(30101)
        f.win()
        const { id: box_id, time } = f.chest()
        const get = (times) => f.call('StaminaBoxGet', { box_id, times })
        const before = f.state()
        assert.throws(() => get(4), { code: ErrorCode.StaminaBoxTimesInvalid })
        assert.throws(() => get(0), { code: ErrorCode.StaminaBoxTimesInvalid })
        assert.deepEqual(f.state(), before)
        f.advanceMs(time * 1000)
        assert.throws(() => get(1), { code: ErrorCode.StaminaBoxExpired })
        assert.throws(() => f.call('StaminaBoxGiveUp', { box_id }), { code: ErrorCode.StaminaBoxExpired })
        assert.deepEqual(f.state(), before)
        const obj = f.chest().worldmapid
        const expired = f.tick()
        assert.equal(f.reply('StaminaBoxSync', expired).boxes[0].finish_time, 0)
        assert.equal(f.state().worldObjects[f.run().map_id + ':' + obj].active, false)
        assert.equal(f.run().scene_objects.find((row) => row.obj_id === obj).complete, false)
        assert(!expired.some((p) => [9513, 9606, 9609].includes(p.id)))
        assert(!f.tick().some((p) => p.id === 9002))
        const reload = [...f.login(), ...f.call('MultiCampaignPlayerLoadFinish')]
        assert.equal(f.reply('StaminaBoxSync', reload).boxes[0].finish_time, 0)
        assert.equal(f.state().worldObjects[f.run().map_id + ':' + obj].active, false)
        const appear = f.protocol.byName.get('SCProtoObjAppearNtf')
        assert(!reload.some((p) => p.id === appear.id && f.protocol.decode(appear.rsp, p.payload).obj?.obj_id === obj))
        assert(!f.run().chest_given_up && !f.run().chest_claimed)
        assert.equal(f.run().battle_complete, true)
        assert.throws(() => get(1), { code: ErrorCode.StaminaBoxExpired })
    } finally {
        f.close()
    }
})
test('an expired crisis chest retires its static object once without a give-up or reward', () => {
    const f = materialServerFixture('crisis-box-expire', { layoutVersion: 5 })
    try {
        const route = f.catalog.get(10101, 'crisis'),
            box = route.chest
        f.call('MultiCampaignCreate', { dungeon_id: route.dungeon.id, scene_type: 12 })
        f.call('MultiCampaignPlayerLoadFinish')
        // Only the final encounter is relevant to this timer.
        const boss = f.catalog.stages(10101, 'crisis').at(-2)
        f.store.transact(f.state().player.basic_info.id, f.game.clock(), (s) => {
            const run = s.entrust.run
            run.stage_index = boss.index
            run.battle_start_time = f.game.clock() - 10
            run.materialStory = { phase: 'done', mid_run: true }
            s.combat.entities = {}
            ensureEntrustSceneObjects(f.tables, s, f.game.clock())
        })
        const hero = f.state().player.heros_info.heros.find((h) => h.type === 1 && !h.trail)
        const enemies = f.living(boss.row.id)
        f.call('BattleInfoReduce', {
            base_time: String(f.game.arenaTime(0)),
            uint64_dic: [hero.guid, ...enemies.map((e) => e.uuid)],
            battle_info: enemies.flatMap((e, i) =>
                (e.hp_phases ?? [e.hp]).map((hp) => ({
                    hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -hp },
                })),
            ),
        })
        assert(f.run().battle_complete)
        const tick = () =>
            f.tick().filter((p) => p.id === 9002 || (p.id === 9103 && f.reply('WorldMapSync', [p]).cmd === 47))
        f.advanceMs((f.run().chest_ready_time + box.time) * 1000 - f.game.arenaTime(0) - 1)
        assert.deepEqual(tick(), [])
        const saved = structuredClone(f.state().crisisDungeons)
        f.advanceMs(1)
        const expired = tick()
        assert.deepEqual(
            expired.map((p) => p.id),
            [9002, 9103],
        )
        assert.deepEqual(
            f.reply('WorldMapSync', expired).map_info.objs.map((o) => [o.obj_id, o.active, o.complete]),
            [[box.worldmapid, false, false]],
        )
        assert.equal(f.reply('StaminaBoxSync', expired).boxes[0].finish_time, 0)
        assert(!f.run().chest_given_up && !f.run().chest_claimed)
        assert.deepEqual(tick(), [])
        assert.deepEqual(f.state().crisisDungeons, saved)
        assert.throws(() => f.call('StaminaBoxGet', { box_id: box.id, times: 1 }), {
            code: ErrorCode.StaminaBoxExpired,
        })
    } finally {
        f.close()
    }
})

const totalExperience = (f) => {
    const basic = f.state().player.basic_info
    let total = basic.exp
    for (let level = 1; level < basic.lv; level++) {
        assert(f.tables.find('player_level', level))
        total += f.tables.find('player_level', level).exp
    }
    return total
}
test('all124 current commission/material quotes match STAMINA_EXP;all400 reachable base/bonus pools contain no player XP', () => {
    const dropGroups = new Map()
    for (const row of new WorldObjectCatalog(tables).get('drop')) {
        if (!dropGroups.has(row.dropId)) dropGroups.set(row.dropId, [])
        dropGroups.get(row.dropId).push(row)
    }
    const visit = (id, ancestors = new Set()) => {
        assert(!ancestors.has(id), 'drop source must not cycle')
        const rows = dropGroups.get(id)
        assert(rows?.length, 'actual current drop source must exist')
        for (const row of rows.filter((value) => value.weight > 0 && value.maxValue > 0)) {
            if (row.type === 27) visit(row.itemId, new Set([...ancestors, id]))
            else
                assert(
                    !(row.type === 10 && row.itemId === 10),
                    'current fee XP must not be duplicated in any possible drop branch',
                )
        }
    }
    let count = 0,
        sources = 0
    for (const [table, kind] of [
        ['dungeon_entrust', undefined],
        ['dungeon_material', 'material'],
    ]) {
        const expected = table === 'dungeon_entrust' ? 32 : 92
        assert.equal(tables.get(table).length, expected)
        for (const row of tables.get(table)) {
            const chest = catalog.chest(row.id, kind),
                costs = parseRewards(chest.need)
            const expectedXp =
                costs
                    .filter((cost) => cost.itemtype === 10 && cost.itemid === 3)
                    .reduce((sum, cost) => sum + cost.itemnum, 0) * 10
            assert([300, 400].includes(expectedXp))
            assert.deepEqual(staminaChestExperience(tables, row.rewardShow, costs, 1), {
                itemtype: 10,
                itemid: 10,
                itemnum: expectedXp,
            })
            assert.deepEqual(
                staminaChestExperience(
                    tables,
                    row.rewardShow,
                    costs.map((cost) => ({ ...cost, itemnum: cost.itemnum * 3 })),
                    3,
                ),
                { itemtype: 10, itemid: 10, itemnum: expectedXp * 3 },
            )
            for (const id of [chest.drop, ...(kind === 'material' ? row.challengeReward.split('|').map(Number) : [])]) {
                visit(id)
                sources++
            }
            count++
        }
    }
    assert.equal(count, 124)
    assert.equal(sources, 400)
})

test('missing/bad rules,ambiguous preview,fee disagreement and numeric overflow use named configuration errors', () => {
    const costs = [{ itemtype: 10, itemid: 3, itemnum: 30 }],
        fake = (value, type = 'int') => ({
            get(name) {
                assert.equal(name, 'game')
                return value === undefined ? [] : [{ title: 'STAMINA_EXP', type, value }]
            },
        }),
        configError = (error) => error.code === ErrorCode.GameConfig
    for (const [source, preview, fee, shares] of [
        [fake(undefined), '10#10#300', costs, 1],
        [fake('0'), '10#10#300', costs, 1],
        [fake('10', 'float'), '10#10#300', costs, 1],
        [fake('10'), '', costs, 1],
        [fake('10'), '10#10#300#600', costs, 1],
        [fake('10'), '10#10#300|10#10#300', costs, 1],
        [fake('10'), '10#10#300', costs, 2],
        [fake('10'), '10#10#300', [], 1],
        [fake('10'), '10#10#300', [{ itemtype: 10, itemid: 3, itemnum: 0xffffffff }], 0xffffffff],
    ])
        assert.throws(() => staminaChestExperience(source, preview, fee, shares), configError)
    assert.equal(staminaChestExperience(fake('10'), '10#10#300|10#706#-1#2|3#400001#2#4', costs, 1).itemnum, 300)
})

test('9974 hero level credits daily and Journey only on a paid chest that upgrades the permanent entry hero', () => {
    const f = materialServerFixture('material-chest-level-goal')
    try {
        f.begin(30101)
        const member = f.run().favor_entry.members.find((row) => row.owned)
        const hero = () => f.state().player.heros_info.heros.find((h) => h.guid === member.hero_guid)
        assert.equal(hero().hero_lv, 1)
        f.win()
        assert.equal(f.state().dailyActive.day.counts[15000] ?? 0, 0)
        assert.ok(!f.state().levelUpSuccesses?.hero)
        const frames = f.call('StaminaBoxGet', { box_id: f.chest().id, times: 1 })
        assert.ok(hero().hero_lv > 1)
        assert.equal(f.state().dailyActive.day.counts[15000], 1)
        assert.equal(f.state().dailyActive.day.counts[15002] ?? 0, 0)
        assert.equal(f.state().journey.targets[4050009].complete, true)
        assert.ok(frames.some((p) => p.id === 6602))
        assert.ok(frames.some((p) => p.id === 11880))
    } finally {
        f.close()
    }
})

test('real material victory pays no XP until9974;two40-stamina shares award800 once with codec rollback and login idempotence', () => {
    const f = materialServerFixture('material-fee-xp-current')
    try {
        f.store.transact(f.state().player.basic_info.id, 0, (state) => {
            const manager = state.player.group_mgrs.find((m) => m.type === 1)
            const control = manager.groups.find((g) => g.id === manager.cur_group).control
            Object.assign(
                state.player.heros_info.heros.find((h) => h.guid === control),
                { hero_lv: 50, hero_exp: 1050 },
            )
        })
        f.begin(30101)
        const member = f.run().favor_entry.members.find((row) => row.owned && !row.favor_eligible)
        const xp = () => f.state().player.heros_info.heros.find((h) => h.guid === member.hero_guid).hero_exp
        assert.equal(xp(), 1050)
        const beforeVictory = totalExperience(f)
        f.win()
        assert.equal(totalExperience(f), beforeVictory)
        const before = f.state(),
            stamina = f.stamina(),
            pending = f.store.pending.get(before.player.basic_info.id),
            encode = f.protocol.encode,
            responseType = f.protocol.byName.get('CSProtoStaminaBoxGet').rsp
        try {
            f.protocol.encode = function (name, ...args) {
                if (name === responseType) throw Error('paid-xp-codec')
                return encode.call(this, name, ...args)
            }
            assert.throws(() => f.call('StaminaBoxGet', { box_id: f.chest().id, times: 2 }), /paid-xp-codec/)
            assert.deepEqual(f.state(), before)
            assert.strictEqual(f.store.pending.get(before.player.basic_info.id), pending)
        } finally {
            f.protocol.encode = encode
        }
        const value = f.reply('StaminaBoxGet', f.call('StaminaBoxGet', { box_id: f.chest().id, times: 2 }))
        assert.deepEqual(
            value.reward.rewards
                .filter((reward) => reward.itemtype === 10 && reward.itemid === 10)
                .map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum })),
            [{ itemtype: 10, itemid: 10, itemnum: 800 }],
        )
        assert.equal(totalExperience(f), beforeVictory + 800)
        assert.equal(value.reward.rewards.find((r) => r.itemtype === 10 && r.itemid === 11).itemnum, 400)
        assert.equal(xp(), 1450, 'the entry protagonist receives XP even without favor')
        assert.deepEqual(
            f.state().player.attr_infos.attrs.find((a) => a.attr_id === 11),
            before.player.attr_infos.attrs.find((a) => a.attr_id === 11),
        )
        assert.equal(f.stamina(), stamina - 80)
        const earned = totalExperience(f)
        assert.deepEqual(
            f.reply('StaminaBoxGet', f.call('StaminaBoxGet', { box_id: f.chest().id, times: 1 })).reward.rewards,
            [],
        )
        f.login()
        assert.deepEqual(
            f.reply('StaminaBoxGet', f.call('StaminaBoxGet', { box_id: f.chest().id, times: 1 })).reward.rewards,
            [],
        )
        assert.equal(totalExperience(f), earned)
        assert.equal(xp(), 1450)
        assert.equal(f.stamina(), stamina - 80)
    } finally {
        f.close()
    }
})

test('a damaged quote or duplicate XP drop cannot charge stamina,change XP or consume the actual victory receipt', () => {
    const f = materialServerFixture('material-fee-xp-reject-current')
    try {
        f.begin(30101)
        f.win()
        const before = f.state(),
            get = f.tables.get,
            drops = WorldObjectCatalog.prototype.drops,
            request = { box_id: f.chest().id, times: 1 }
        try {
            f.tables.get = function (name, ...args) {
                const rows = get.call(this, name, ...args)
                return name === 'game' ? rows.filter((row) => row.title !== 'STAMINA_EXP') : rows
            }
            assert.throws(
                () => f.call('StaminaBoxGet', request),
                (error) => error.code === ErrorCode.GameConfig,
            )
            assert.deepEqual(f.state(), before)
        } finally {
            f.tables.get = get
        }
        try {
            WorldObjectCatalog.prototype.drops = function (id, ...args) {
                const rows = drops.call(this, id, ...args)
                return id === f.chest().drop ? [...rows, { itemtype: 10, itemid: 10, itemnum: 300 }] : rows
            }
            assert.throws(
                () => f.call('StaminaBoxGet', request),
                (error) => error.code === ErrorCode.GameConfig,
            )
            assert.deepEqual(f.state(), before)
        } finally {
            WorldObjectCatalog.prototype.drops = drops
        }
        f.store.transact(f.state().player.basic_info.id, 0, (state) => {
            state.player.attr_infos.attrs.find((row) => row.attr_id === 3).attr_val = '1'
        })
        const poor = f.state()
        assert.throws(
            () => f.call('StaminaBoxGet', request),
            (error) => error.code === ErrorCode.ItemNotEnough,
        )
        assert.deepEqual(f.state(), poor)
        f.store.transact(f.state().player.basic_info.id, 0, (state) => {
            state.player.attr_infos.attrs.find((row) => row.attr_id === 3).attr_val =
                before.player.attr_infos.attrs.find((row) => row.attr_id === 3).attr_val
        })
        f.call('StaminaBoxGet', request)
        assert.equal(f.run().chest_claimed, true)
    } finally {
        f.close()
    }
})
