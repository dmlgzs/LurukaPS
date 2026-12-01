import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ensureHome } from '../src/home.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { accessoryProductionChoices } from '../src/accessory-production.js'
import { battlePassTaskModel, battlePassTaskSnapshot } from '../src/battle-pass-tasks.js'
import { prepareBattlePass } from '../src/battle-pass.js'

test('current equipment weekly task counts typed claimed outputs through partial cancellation, rollback and week rollover', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    let now = Date.UTC(2026, 10, 3, 4) / 1000,
        seq = 1
    const game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0 }),
        session = {}
    const call = (name, data = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, data) : Buffer.alloc(0),
        })
    }
    const state = () => store.load(session.id).state,
        task = () => battlePassTaskSnapshot(tables, state(), now).week_task.find((row) => row.task_id === 1001208),
        start = (count) => call('ProductOrnamentStart', { build_guid: 20, product_id: 1, count, select_material: [] }),
        jobs = () => state().home.productionJobs[20] ?? []
    try {
        call('EnterGame', { open_id: 'current-pass-equipment' })
        const recipe = tables.find('accessory_product', 1),
            leaf = [...accessoryProductionChoices(tables, recipe.dropId).leaves.values()][0]
        store.transact(session.id, 0, (s) => {
            const home = ensureHome(tables, s)
            home.builds.push({
                guid: 20,
                build_id: 20241,
                build_type: 8,
                status: 1,
                locate: { block_id: 101, anchor: 6750239, direction: 0 },
            })
            s.player.basic_info.lv = 45
            const [, id] = recipe.unlockCondition.split('#').map(Number)
            s.materialDungeonRecords = {
                [id]: {
                    material_id: id,
                    difficulty_id: tables.find('dungeon_material', id).diff,
                    material_star: 0,
                    success_count: 1,
                    success_time: String(now),
                },
            }
            grantRewards(
                tables,
                s,
                parseRewards(recipe.material).map((row) => ({ ...row, itemnum: row.itemnum * 10 })),
            )
            grantRewards(tables, s, [leaf])
            // Trusted undated legacy totals and an acquired equipment instance
            // cannot establish this week's particular station/output facts.
            home.craftCounts = { 1: 999 }
            home.productionProgress = { version: 1, counts: { [`8:33:${leaf.itemid}`]: 40 } }
            prepareBattlePass(tables, s, now).ledger.tasks.week.counts[12018] = 999
        })
        const row = battlePassTaskModel(tables).rows.find((entry) => entry.id === 1001208)
        assert(row.supported)
        assert.equal(row.condition, '12018|8|33|0|5')
        assert.equal(task().curr_count, 0)
        const originalEquipment = state().ornaments.length
        start(4)
        assert.equal(task().curr_count, 0)
        const initial = structuredClone(jobs())
        now = initial[0].start + initial[0].seconds
        call('GachaData')
        assert.equal(task().curr_count, 0, 'completion alone does not grant under the declared successful-claim policy')
        call('ProductCancel', { guid: 20, product_guids: initial.map((job) => job.guid) })
        assert.equal(task().curr_count, 1, 'cancel claims the finished unit but refunds the three unfinished units')
        assert.equal(state().ornaments.length, originalEquipment + 1)
        assert.equal(jobs().length, 0)
        start(4)
        now = Math.max(...jobs().map((job) => job.start + job.seconds))
        call('GachaData')
        assert.equal(task().curr_count, 1)
        const request = { guid: 20, product_guids: jobs().map((job) => job.guid) },
            entry = protocol.byName.get('CSProtoProductFinish'),
            encode = protocol.encode,
            before = structuredClone(store.load(session.id)),
            held = state().battlePass
        protocol.encode = function (type, ...args) {
            if (type === entry.rsp) throw Error('equipment-period-rollback')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => call('ProductFinish', request), /equipment-period-rollback/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(store.load(session.id), before)
        assert.deepEqual(held, before.state.battlePass)
        const packets = call('ProductFinish', request),
            push = packets.find((packet) => packet.id === 18006)
        assert(push)
        assert.equal(
            protocol.decode(protocol.byId.get(18006).rsp, push.payload).one_task.find((item) => item.task_id === row.id)
                .curr_count,
            5,
        )
        assert(packets.indexOf(push) < packets.findIndex((packet) => packet.id === entry.id))
        assert.equal(state().ornaments.length, originalEquipment + 5)
        assert.equal(task().state, 1)
        const completedState = structuredClone(state())
        assert.throws(() => call('ProductFinish', request))
        assert.deepEqual(state(), completedState)
        const claimed = call('BattlePassGetTaskReward', { task_id: row.id })
        assert.equal(
            protocol.decode(protocol.byId.get(18002).rsp, claimed.find((packet) => packet.id === 18002).payload)
                .rewards[0].itemnum,
            600,
        )
        assert.equal(task().state, 2)
        const repeat = call('BattlePassGetTaskReward', { task_id: row.id })
        assert.deepEqual(
            protocol.decode(protocol.byId.get(18002).rsp, repeat.find((packet) => packet.id === 18002).payload).rewards,
            [],
        )
        const weekEnd = battlePassTaskSnapshot(tables, state(), now).weekEnd
        start(1)
        const pending = structuredClone(jobs()[0])
        now = weekEnd
        call('GachaData')
        assert.equal(task().curr_count, 0, 'lifetime production totals and last-week facts do not fill the new week')
        call('ProductFinish', { guid: 20, product_guids: [pending.guid] })
        assert.equal(task().curr_count, 1, 'a previously completed unit is credited in its actual claim week')
        assert.equal(prepareBattlePass(tables, state(), now).ledger.tasks.week.counts[12018], undefined)
    } finally {
        store.close()
    }
})
