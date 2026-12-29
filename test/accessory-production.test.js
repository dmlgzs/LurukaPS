import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ensureHome } from '../src/home.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { accessoryProductionPlan, accessoryProductionChoices } from '../src/accessory-production.js'
import { ErrorCode } from '../src/error-codes.js'
import { claimProductionStock } from '../src/production-claims.js'
import { getEntrustCatalog } from '../src/entrust.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { group } from '../src/handlers/common.js'
import { savedRow } from './helpers/committed-player.js'
const stock = (s, id) => s.player.sbag_infos.items.filter((x) => x.itemid === id).reduce((n, x) => n + x.itemnum, 0)
const wallet = (s, id) => BigInt(s.player.attr_infos.attrs.find((x) => x.attr_id === id)?.attr_val ?? 0)
const materialSelection = (tables, row) =>
    String(row.materialSelect)
        .split('|')
        .filter(Boolean)
        .map((group) => {
            const option = tables
                .get('products_material_group')
                .find((entry) => entry.materialGroupId === Number(group))
            assert(option, 'Current material group must have a selectable option')
            return option.Id
        })
const materialCosts = (tables, row, choices) => {
    const result = new Map()
    for (const item of [
        ...parseRewards(row.material),
        ...choices.flatMap((id) =>
            parseRewards(tables.get('products_material_group').find((entry) => entry.Id === id).material),
        ),
    ]) {
        const key = item.itemtype + ':' + item.itemid,
            previous = result.get(key)
        result.set(key, { ...item, itemnum: (previous?.itemnum ?? 0) + item.itemnum })
    }
    return [...result.values()]
}
function fixture(name, unlocked = true) {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    let now = 1800000000,
        seq = 1
    const game = new Game(protocol, store, tables, { clock: () => now }),
        session = {}
    const call = (name, data = {}, who = session) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(who, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, data) : Buffer.alloc(0),
        })
    }
    call('EnterGame', { open_id: name })
    game.rng = () => 0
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
        if (unlocked)
            s.materialDungeonRecords = Object.fromEntries(
                tables.get('dungeon_material').map((row) => [
                    row.id,
                    {
                        material_id: row.id,
                        material_star: 0,
                        success_count: 1,
                        difficulty_id: row.diff,
                        success_time: String(now),
                    },
                ]),
            )
        const needed = new Map()
        for (const row of tables.get('accessory_product'))
            for (const item of [
                ...materialCosts(tables, row, materialSelection(tables, row)),
                ...parseRewards(row.locateCost),
            ])
                needed.set(item.itemtype + ':' + item.itemid, { ...item, itemnum: 10000 })
        grantRewards(tables, s, [...needed.values()])
    })
    return {
        tables,
        protocol,
        store,
        game,
        session,
        call,
        state: () => store.load(session.id).state,
        advance: (n) => (now += n),
        now: () => now,
        reload: () => call('EnterGame', { open_id: name }, {}),
    }
}
const request = { build_guid: 20, product_id: 1, count: 1, select_material: [] }
const response = (f, packets, id) =>
    f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)

test('all22 current recipes and every designated leaf plan with current selected materials without changing the player', () => {
    const f = fixture('accessory-production-catalog')
    try {
        const s = f.state(),
            b = s.home.builds.find((x) => x.guid === 20),
            saved = structuredClone(s)
        let targets = 0
        for (const row of f.tables.get('accessory_product')) {
            const selectedMaterials = materialSelection(f.tables, row)
            const plan = accessoryProductionPlan(f.tables, s, b, {
                ...request,
                product_id: row.id,
                select_material: selectedMaterials,
            })
            assert.equal(plan.seconds, row.time * 60)
            assert.deepEqual(plan.costs, materialCosts(f.tables, row, selectedMaterials))
            for (const id of plan.leaves.keys()) {
                const selected = accessoryProductionPlan(f.tables, s, b, {
                    ...request,
                    product_id: row.id,
                    select_material: selectedMaterials,
                    designated_item_id: id,
                })
                assert.equal(selected.target, id)
                assert.deepEqual(selected.locateCosts, parseRewards(row.locateCost))
                targets++
            }
        }
        assert.equal(f.tables.get('accessory_product').length, 22)
        assert.equal(f.tables.get('accessory_product').filter((row) => row.materialSelect).length, 20)
        assert(targets > 70)
        assert.deepEqual(s, saved)
        const choices = accessoryProductionChoices(f.tables, 660001)
        const root = f.tables.get('drop').filter((row) => row.dropId === 660001)
        assert.equal(root.length, 1)
        assert.equal(root[0].type, 27)
        const leaves = f.tables.get('drop').filter((row) => row.dropId === root[0].itemId && row.weight > 0)
        let cumulative = 0
        const boundaries = leaves.flatMap((row) => {
            const first = cumulative
            cumulative += row.weight
            return [
                [first, row.itemId],
                [cumulative - 1, row.itemId],
            ]
        })
        assert.equal(cumulative, 10000)
        for (const [draw, id] of boundaries) {
            const values = [0, 0, draw, 0]
            assert.equal(
                choices.drops.drops(660001, (max) => {
                    const n = values.shift()
                    assert(n >= 0 && n < max)
                    return n
                })[0].itemid,
                id,
            )
        }
    } finally {
        f.store.close()
    }
})

test('forged batch checks the existing bag once and keeps separate job qualities with a stale cursor', () => {
    const f = fixture('forge-bag-cursor')
    try {
        f.call('ProductOrnamentStart', { ...request, count: 4, designated_item_id: 50017 })
        f.advance(255)
        const state = structuredClone(f.state())
        const qualities = [1, 2, 3, 4]
        state.home.productionJobs[20].forEach((job, index) => {
            job.forgeQuality.quality = qualities[index]
        })
        const rows = Array.from({ length: 32 }, (_, i) => ({ guid: i + 2 }))
        const size = rows.length
        let reads = 0
        state.ornaments = new Proxy(rows, {
            get(list, key) {
                if (typeof key === 'string' && /^\d+$/.test(key)) reads++
                return list[key]
            },
        })
        state.nextOrnamentGuid = 1
        const { reward } = claimProductionStock(
            { state, tables: f.tables, now: f.now(), randomInt: () => 0 },
            { guid: 20, is_all: true },
        )
        assert.equal(reads, size)
        assert.deepEqual(
            reward.rewards.map((item) => item.guid),
            ['34', '35', '36', '37'],
        )
        assert.equal(state.nextOrnamentGuid, 38)
        assert.deepEqual(
            rows.slice(size).map((item) => item.quality),
            qualities,
        )
        assert.equal(state.home.productionJobs[20].length, 0)
    } finally {
        f.store.close()
    }
})

test('10202 consumes a batch once, uses independent queue slots and refunds actual unfinished costs', () => {
    const f = fixture('accessory-production-batch')
    try {
        const before = structuredClone(f.state())
        const started = f.call('ProductOrnamentStart', { ...request, count: 3 })
        assert.deepEqual(response(f, started, 6102).recent_products, [
            { type: 8, products: [{ product_id: request.product_id, build_id: 20 }] },
        ])
        let s = f.state(),
            jobs = s.home.productionJobs[20]
        assert.equal(jobs.length, 3)
        assert(jobs.every((x) => x.count === 1 && x.kind === 'accessory' && x.seconds === 60))
        assert.deepEqual(
            jobs.map((x) => x.start),
            [1800000000, 1800000060, 1800000120],
        )
        assert.equal(stock(s, 353016), stock(before, 353016) - 30)
        assert.equal(stock(s, 313001), stock(before, 313001) - 15)
        assert.equal(wallet(s, 705), wallet(before, 705) - 150n)
        const saved = structuredClone(s)
        assert.throws(
            () => f.call('ProductOrnamentStart', { ...request, count: 2 }),
            (e) => e.code === ErrorCode.ProductQueueFull,
        )
        assert.deepEqual(f.state(), saved)
        assert.throws(() => f.call('ProductFinish', { guid: 20, is_all: true }))
        f.advance(60)
        f.game.tick(f.session.id)
        const claimed = f.call('ProductFinish', { guid: 20, product_guids: [jobs[0].guid] })
        const ack = f.protocol.byName.get('CSProtoProductFinish').id,
            reply = response(f, claimed, ack)
        assert.equal(reply.reward.src, 37)
        assert.equal(reply.reward.rewards[0].itemtype, 15)
        assert.equal(reply.reward.rewards[0].itemid, f.tables.find('accessory_customed', 50017).accessoryId)
        assert(claimed.findIndex((x) => x.id === 6029) < claimed.findIndex((x) => x.id === ack))
        assert.equal(f.state().ornaments.length, 1)
        const canceled = f.call('ProductCancel', { guid: 20, is_all: true })
        assert.equal(response(f, canceled, f.protocol.byName.get('CSProtoProductCancel').id).reward.src, 38)
        s = f.state()
        assert.equal(stock(s, 353016), stock(before, 353016) - 10)
        assert.equal(stock(s, 313001), stock(before, 313001) - 5)
        assert.equal(wallet(s, 705), wallet(before, 705) - 50n)
        assert.equal(s.home.builds.find((x) => x.guid === 20).specials.length, 0)
        assert.equal(s.home.craftCounts[1], 1)
        assert.throws(() => f.call('ProductFinish', { guid: 20, is_all: true }))
        assert.throws(() => f.call('ProductCancel', { guid: 20, product_guids: [jobs[1].guid] }))
    } finally {
        f.store.close()
    }
})

test('designated crafting publishes the custom ID and costs, resumes after login and creates unique actual instances', () => {
    const f = fixture('accessory-production-designated')
    try {
        const before = structuredClone(f.state())
        const started = f.call('ProductOrnamentStart', { ...request, count: 2, designated_item_id: 50018 })
        const homePacket = started.find((p) => p.id === f.protocol.byName.get('CSProtoHomeSync').id)
        const homeWire = f.protocol.decode(f.protocol.byName.get('CSProtoHomeSync').rsp, homePacket.payload)
        const special = homeWire.home_builds.find((x) => x.guid === 20).specials
        assert.equal(special.length, 2)
        assert(
            special.every(
                (x) =>
                    x.designate_item_id === 50018 &&
                    x.designate_item_type === 33 &&
                    x.designate_cost[0].itemid === 605111,
            ),
        )
        assert.equal(stock(f.state(), 605111), stock(before, 605111) - 2)
        let b = f.state().home.builds.find((x) => x.guid === 20)
        assert.equal(b.specials.length, 2)
        assert(
            b.specials.every(
                (x) =>
                    x.designate_item_id === 50018 &&
                    x.designate_item_type === 33 &&
                    x.designate_cost[0].itemid === 605111,
            ),
        )
        f.advance(30)
        f.reload()
        b = f.state().home.builds.find((x) => x.guid === 20)
        assert(b.specials.every((x) => x.designate_item_id === 50018))
        f.advance(90)
        f.call('ProductFinish', { guid: 20, is_all: true })
        const items = f.state().ornaments,
            custom = f.tables.find('accessory_customed', 50018)
        assert.equal(items.length, 2)
        assert.equal(new Set(items.map((x) => x.guid)).size, 2)
        assert(items.every((x) => x.id === custom.accessoryId && x.grade === custom.grade && x.quality > 0))
        assert.equal(f.state().home.builds.find((x) => x.guid === 20).specials.length, 0)
        f.store.flushPending()
        assert.equal(JSON.parse(savedRow(f.store, f.session.id).state).ornaments.length, 2)
    } finally {
        f.store.close()
    }
})

test('technology10093 applies per-unit native rounding and cancellation returns the discounted debit', () => {
    const f = fixture('accessory-production-discount')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.home.technology.levels[10093] = { level: 1, lastTime: 0, isOpened: true }
        })
        const before = structuredClone(f.state())
        const quote = (state) =>
            accessoryProductionPlan(
                f.tables,
                state,
                state.home.builds.find((b) => b.guid === 20),
                request,
            ).costs.find((item) => item.itemid === 705).itemnum
        assert.equal(quote(before), 45)
        const reset = structuredClone(before)
        delete reset.home.technology.levels[10093]
        assert.equal(quote(reset), 50, 'a cached discount cannot be used by an unqualified player')
        f.call('ProductOrnamentStart', { ...request, count: 2, designated_item_id: 50017 })
        assert.equal(stock(f.state(), 353016), stock(before, 353016) - 18)
        assert.equal(stock(f.state(), 313001), stock(before, 313001) - 8)
        assert.equal(wallet(f.state(), 705), wallet(before, 705) - 90n)
        assert.equal(stock(f.state(), 605111), stock(before, 605111) - 2)
        f.call('ProductCancel', { guid: 20, is_all: true })
        assert.equal(stock(f.state(), 353016), stock(before, 353016))
        assert.equal(stock(f.state(), 313001), stock(before, 313001))
        assert.equal(wallet(f.state(), 705), wallet(before, 705))
        assert.equal(stock(f.state(), 605111), stock(before, 605111))
    } finally {
        f.store.close()
    }
})

test('invalid recipes, ownership, retained parameters, targets and shortages leave the full state unchanged', () => {
    const f = fixture('accessory-production-invalid')
    try {
        const base = structuredClone(f.state()),
            cases = [
                { r: { ...request, product_id: 0xffffffff }, code: ErrorCode.ProductConfNotExist },
                { r: { ...request, build_guid: 0xffffffff }, code: ErrorCode.HomeNoBuild },
                { r: { ...request, build_guid: 1 }, code: ErrorCode.ProductConfReqGroupNotMatch },
                { r: { ...request, count: 0 }, code: ErrorCode.HomeProductStartContError },
                { r: { ...request, count: 5 }, code: ErrorCode.ProductQueueFull },
                { r: { ...request, ornament_guid: 1 }, code: ErrorCode.ProductSelectMaterialFail },
                { r: { ...request, designated_item_id: 1110111 }, code: ErrorCode.ProductSelectMaterialFail },
                { change: (s) => delete s.materialDungeonRecords[30101], code: ErrorCode.ProductUnlockCondition },
                {
                    change: (s) => (s.home.builds.find((x) => x.guid === 20).status = 0),
                    code: ErrorCode.HomeBuildInvalidStatus,
                },
                {
                    change: (s) => (s.player.attr_infos.attrs.find((x) => x.attr_id === 705).attr_val = '0'),
                    code: ErrorCode.ItemNotEnough,
                },
            ]
        for (const c of cases) {
            f.store.transact(f.session.id, 0, (s) => {
                Object.assign(s, structuredClone(base))
                c.change?.(s)
            })
            const before = structuredClone(f.state())
            assert.throws(
                () => f.call('ProductOrnamentStart', c.r ?? request),
                (e) => e.code === c.code,
            )
            assert.deepEqual(f.state(), before)
        }
    } finally {
        f.store.close()
    }
})

test('a real9510 material clear unlocks10202 without a fabricated completion and the crafted instance arrives on finish', () => {
    const f = fixture('accessory-production-real-clear', false)
    try {
        assert.throws(
            () => f.call('ProductOrnamentStart', request),
            (e) => e.code === ErrorCode.ProductUnlockCondition,
        )
        // Current material entry requires actual NPC step24 completion. This
        // is the existing verified current sender sequence, not a synthetic
        // materialDungeonRecords entry or a direct unlock flag.
        const graph = new TaskGraphs(f.tables).get(106015)
        f.store.transact(f.session.id, 0, (state) => {
            state.taskEpochs ??= {}
            state.taskEpochs[106015] = 1
            state.tasks = [
                {
                    task_id: 106015,
                    nodes: [makeNode(graph, 24, state)],
                    finish_nodes: [22],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1800000000,
                },
            ]
            state.taskRecords = (state.taskRecords ?? []).filter(
                (row) => row.task_id !== 106015 && row.task_id !== 106014,
            )
            state.taskRecords.push({ task_id: 106014, count: 1, time: 1799999999 })
            const npc = f.tables.find('worldmap_100', 400085),
                xyz = npc.position.split('|').map((value) => Math.round(Number(value) * 100))
            state.world.map_id = 100
            state.world.pos = { x: xyz[0], y: xyz[1], z: xyz[2] }
        })
        f.call('TaskClientBefore', { task_id: 106015, node_id: 24 })
        f.call('ClientBehaviourRecord', { key: 1001, args: [400085, 106015, 24, 0, 1] })
        f.call('TaskClientCondAfter', { task_id: 106015, node_id: 24, indexes: [0] })
        f.call('TaskClientAfter', { task_id: 106015, node_id: 24 })
        assert(
            f
                .state()
                .tasks.find((task) => task.task_id === 106015)
                .finish_nodes.includes(24),
        )
        assert.equal(f.state().materialDungeonRecords?.[30101], undefined)
        f.call('MultiCampaignCreate', { dungeon_id: 31960, scene_type: 12 })
        f.call('MultiCampaignPlayerLoadFinish')
        const stages = getEntrustCatalog(f.tables).stages(30101),
            marker = stages[0].row.id
        f.call('WorldObjInteract', {
            objs: [{ obj: { obj_id: marker, complete: true, state_data: { step: 0 } }, interact_type: 2 }],
        })
        for (const stage of stages.filter((x) => x.type === 50)) {
            f.advance(1)
            const s = f.state(),
                enemies = Object.values(s.combat.entities).filter(
                    (x) => enemyDefinition(f.tables, s, x.uuid)?.object_id === stage.row.id && x.hp > 0,
                )
            assert(enemies.length > 0, 'Actual current stage must publish live enemy actors before damage')
            f.call('BattleInfoReduce', {
                uint64_dic: [group(s).control, ...enemies.map((x) => x.uuid)],
                battle_info: enemies.map((x, i) => ({
                    hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -x.hp },
                })),
                base_time: String(f.now() * 1000),
            })
        }
        assert.equal(
            f.state().materialDungeonRecords?.[30101]?.success_count,
            1,
            JSON.stringify({
                run: f.state().entrust.run,
                entities: Object.values(f.state().combat.entities).map((row) => ({
                    uuid: row.uuid,
                    hp: row.hp,
                    alive_state: row.alive_state,
                    object_id: row.object_id,
                })),
            }),
        )
        f.call('MultiCampaignQuit')
        f.call('ProductOrnamentStart', { ...request, designated_item_id: 50017 })
        f.advance(60)
        f.call('ProductFinish', { guid: 20, is_all: true })
        assert.equal(f.state().ornaments.length, 1)
        assert.equal(f.state().ornaments[0].id, f.tables.find('accessory_customed', 50017).accessoryId)
    } finally {
        f.store.close()
    }
})

test('forging dispatch uses AccessoryTimeReduct and removing the worker retimes work without resetting its progress', () => {
    const f = fixture('accessory-production-worker')
    try {
        let petId
        f.store.transact(f.session.id, 0, (s) => {
            const worker = s.pets[0]
            petId = worker.guid
            Object.assign(worker, {
                labor_infos: [{ labor_id: 11, labor_grade: 20 }],
                talent_id: [],
                satiety_val: 10000,
                work_status: 0,
                work_build: 0,
                hero_id: '0',
            })
            s.world.map_id = Number(f.tables.get('game').find((x) => x.title === 'HOME_ID').value)
        })
        f.call('PetStationed', { build_guid: 20, build_type: 2, pet_guid: petId })
        f.call('ProductOrnamentStart', request)
        let job = f.state().home.productionJobs[20][0]
        assert.equal(job.seconds, 42)
        const originalStart = job.start,
            choice = structuredClone(job.rewards)
        f.advance(10)
        f.call('PetStationed', { build_guid: 20, build_type: 2, pet_guid: '0' })
        job = f.state().home.productionJobs[20][0]
        assert.equal(job.seconds, 60)
        assert(job.start < originalStart)
        assert.deepEqual(job.rewards, choice)
        f.advance(46)
        f.call('ProductFinish', { guid: 20, is_all: true })
        assert.equal(f.state().ornaments.length, 1)
    } finally {
        f.store.close()
    }
})

test('a damaged generation recipe rolls back both a queued start and a finished claim without losing the paid job', () => {
    const f = fixture('accessory-production-bad-custom'),
        custom = f.tables.find('accessory_customed', 50017),
        original = custom.quality
    try {
        custom.quality = '1#0'
        let before = structuredClone(f.state())
        assert.throws(
            () => f.call('ProductOrnamentStart', { ...request, designated_item_id: 50017 }),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(f.state(), before)
        custom.quality = original
        f.call('ProductOrnamentStart', { ...request, designated_item_id: 50017 })
        f.advance(60)
        custom.quality = '1#0'
        before = structuredClone(f.state())
        assert.throws(
            () => f.call('ProductFinish', { guid: 20, is_all: true }),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(f.state(), before)
        custom.quality = original
        f.call('ProductFinish', { guid: 20, is_all: true })
        assert.equal(f.state().ornaments.length, 1)
    } finally {
        custom.quality = original
        f.store.close()
    }
})

test('current selected-material batch rejects bad choices, refunds its exact debit and atomically survives codec/SQL failures', () => {
    const f = fixture('accessory-production-current-materials'),
        encode = f.protocol.encode.bind(f.protocol)
    try {
        const recipe = f.tables
                .get('accessory_product')
                .find((row) => row.materialSelect && !row.materialSelect.includes('|')),
            selected = materialSelection(f.tables, recipe),
            target = [...accessoryProductionChoices(f.tables, recipe.dropId).leaves.keys()][0],
            input = {
                ...request,
                product_id: recipe.id,
                count: 2,
                designated_item_id: target,
                select_material: selected,
            },
            expectedCosts = [...materialCosts(f.tables, recipe, selected), ...parseRewards(recipe.locateCost)],
            snapshot = () => f.store.load(f.session.id),
            initial = snapshot()
        const other = f.tables
            .get('products_material_group')
            .find((row) => row.materialGroupId !== Number(recipe.materialSelect))
        for (const [choices, code] of [
            [[], ErrorCode.ProductConfReqSizeNotMatch],
            [[0], ErrorCode.ProductSelectMaterialFail],
            [[other.Id], ErrorCode.ProductConfReqGroupNotMatch],
            [[...selected, selected[0]], ErrorCode.ProductConfReqSizeNotMatch],
        ]) {
            assert.throws(() => f.call('ProductOrnamentStart', { ...input, select_material: choices }), { code })
            assert.deepEqual(snapshot(), initial)
        }
        const codecFailure = (name, request, rsp, message) => {
            const before = snapshot()
            f.protocol.encode = (type, data) => {
                if (type === rsp) throw Error(message)
                return encode(type, data)
            }
            try {
                assert.throws(() => f.call(name, request), new RegExp(message))
                assert.deepEqual(snapshot(), before)
            } finally {
                f.protocol.encode = encode
            }
        }
        const sqlFailure = (name, request) => {
            const before = snapshot()
            f.store.db.exec(
                "CREATE TEMP TRIGGER accessory_current_fail BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT, 'accessory current SQL'); END",
            )
            try {
                assert.throws(() => f.call(name, request), /accessory current SQL/)
                assert.deepEqual(snapshot(), before)
            } finally {
                f.store.db.exec('DROP TRIGGER accessory_current_fail')
            }
        }
        codecFailure(
            'ProductOrnamentStart',
            input,
            f.protocol.byName.get('CSProtoProductOrnamentStart').rsp,
            'accessory current accept codec',
        )
        sqlFailure('ProductOrnamentStart', input)
        f.call('ProductOrnamentStart', input)
        for (const cost of expectedCosts) {
            const read = cost.itemtype === 3 ? stock : wallet,
                multiplier = cost.itemtype === 3 ? 2 : 2n,
                amount = cost.itemtype === 3 ? cost.itemnum : BigInt(cost.itemnum)
            assert.equal(read(f.state(), cost.itemid), read(initial.state, cost.itemid) - amount * multiplier)
        }
        f.call('ProductCancel', { guid: 20, is_all: true })
        for (const cost of expectedCosts) {
            const read = cost.itemtype === 3 ? stock : wallet
            assert.equal(read(f.state(), cost.itemid), read(initial.state, cost.itemid))
        }
        assert.equal(f.state().ornaments?.length ?? 0, 0)
        f.call('ProductOrnamentStart', input)
        const jobs = f.state().home.productionJobs[20],
            claim = { guid: 20, product_guids: jobs.map((job) => job.guid) }
        f.advance(jobs[0].seconds * 2)
        codecFailure(
            'ProductFinish',
            claim,
            f.protocol.byName.get('CSProtoProductFinish').rsp,
            'accessory current claim codec',
        )
        sqlFailure('ProductFinish', claim)
        f.call('ProductFinish', claim)
        assert.equal(f.state().ornaments.length, 2)
        assert.equal(new Set(f.state().ornaments.map((item) => item.guid)).size, 2)
        const completed = snapshot()
        assert.throws(() => f.call('ProductFinish', claim))
        assert.deepEqual(snapshot(), completed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
