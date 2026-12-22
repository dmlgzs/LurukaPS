import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ornamentFixture } from './helpers/ornament-fixture.js'
import { createCustomOrnaments } from '../src/ornaments.js'
import { nextOrnamentLevel } from '../src/ornament-upgrade.js'
import { grantRewards } from '../src/rewards.js'
import { inventorySync, spend } from '../src/inventory.js'
import { ornamentStarPlan } from '../src/ornament-star.js'
import { queryDraft } from '../src/query-draft.js'

test(
    'current eleven-step auto upgrade publishes keyed deltas and keeps durability, rollback and later grants',
    { timeout: 60000 },
    () => {
        const temporary = fs.realpathSync(os.tmpdir()),
            directory = fs.mkdtempSync(path.join(temporary, 'luruka-ornament-auto-')),
            file = path.join(directory, 'private.sqlite'),
            previousNow = Date.now
        let f
        Date.now = () => 1800000000000
        try {
            f = ornamentFixture('ornament-auto-delta', { filename: file, layoutVersion: 5 })
            f.game.rng = (min, max) => (max === undefined ? 0 : min)
            const config = f.tables.get('accessory_customed').find((r) => r.accessoryId === 1462011)
            assert(config, 'current capture accessory has a current creation row')
            const costs = new Map()
            for (let lv = 0; lv < 11; lv++)
                for (const cost of nextOrnamentLevel(f.tables, { id: 1462011, lv }).costs) {
                    const key = cost.itemtype + ':' + cost.itemid
                    const row = costs.get(key) ?? { ...cost, itemnum: 0 }
                    row.itemnum += cost.itemnum
                    costs.set(key, row)
                }
            const materials = new Set([...costs.values()].filter((c) => c.itemtype === 3).map((c) => c.itemid))
            f.store.transact(f.session.id, 0, (s) => {
                s.ornaments = []
                s.nextOrnamentGuid = 1
                createCustomOrnaments(f.tables, s, config.id, 88, () => 0)
                s.player.sbag_infos.items = f.tables
                    .get('common_item')
                    .filter((r) => !materials.has(r.id))
                    .slice(0, 975 - materials.size)
                    .map((r, i) => ({
                        itemid: r.id,
                        itemtype: 3,
                        itemnum: 2,
                        guid: String(9007199254741000n + BigInt(i)),
                    }))
                delete s.inventoryVersion
                grantRewards(f.tables, s, [...costs.values()])
            })
            const hero = f.state().player.heros_info.heros[0]
            f.call('MoveOrnament', { hero_id: hero.guid, ornament_guid: 60 })
            const session = {}
            f.call('EnterGame', { open_id: 'ornament-auto-delta' }, session)
            f.store.setOnline(session.id, true, session.token)
            const call = (name, data) => f.call(name, data, session),
                initial = f.state(),
                clientItems = new Map(
                    initial.player.sbag_infos.items.filter((r) => r.itemnum).map((r) => [r.guid, r.itemnum]),
                ),
                clientOrnaments = new Map(initial.ornaments.map((r) => [r.guid, r.lv])),
                decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
            assert.equal(initial.ornaments.length, 88)
            assert.equal(initial.player.sbag_infos.items.length, 975)
            let sawZero = false
            for (let step = 1; step <= 11; step++) {
                const packets = call('UpgradeOrnament', { u32: 60 })
                assert(Array.isArray(packets), 'each level remains synchronously durable before ACK')
                assert.equal(packets.at(-1).id, 6021)
                const updates = packets.filter((p) => p.id === 6029)
                assert.equal(updates.length, 1, 'one update, without the redundant empty update')
                const update = decode(updates[0])
                assert.deepEqual(
                    update.ornaments.map((r) => r.guid),
                    [60],
                )
                assert.equal(update.ornaments[0].lv, step)
                for (const row of update.ornaments) clientOrnaments.set(row.guid, row.lv)
                for (const packet of packets.filter((p) => p.id === 5008)) {
                    const items = decode(packet).sbag_infos?.items ?? []
                    assert(items.length <= materials.size, 'only changed stacks are synchronized')
                    for (const item of items) {
                        assert(BigInt(item.guid) > BigInt(Number.MAX_SAFE_INTEGER))
                        if (!item.itemnum) {
                            sawZero = true
                            clientItems.delete(item.guid)
                        } else clientItems.set(item.guid, item.itemnum)
                    }
                }
                const saved = f.state()
                assert.deepEqual(
                    clientItems,
                    new Map(saved.player.sbag_infos.items.filter((r) => r.itemnum).map((r) => [r.guid, r.itemnum])),
                )
                assert.deepEqual(clientOrnaments, new Map(saved.ornaments.map((r) => [r.guid, r.lv])))
                assert(
                    packets.some((p) => p.id === 10006),
                    'worn attributes still update before ACK',
                )
            }
            assert(sawZero, 'exhausted stacks keep the client removal command')
            const nextCosts = nextOrnamentLevel(
                f.tables,
                f.state().ornaments.find((r) => r.guid === 60),
            ).costs
            f.store.transact(session.id, 0, (s) => grantRewards(f.tables, s, nextCosts))
            f.store.transact(
                session.id,
                0,
                (s) => {
                    s.world.pos.x += 1
                },
                { defer: true },
            )
            const pending = f.store.pending.get(session.id),
                pendingBefore = structuredClone(pending.state)
            const before = structuredClone(f.state()),
                cache = session.syncCache,
                encode = f.protocol.encode
            f.protocol.encode = function (type, ...args) {
                if (type === this.byId.get(6021).rsp) throw Error('auto-upgrade-ack-codec')
                return encode.call(this, type, ...args)
            }
            try {
                assert.throws(() => call('UpgradeOrnament', { u32: 60 }), /auto-upgrade-ack-codec/)
            } finally {
                f.protocol.encode = encode
            }
            assert.deepEqual(f.state(), before)
            assert.equal(session.syncCache, cache)
            assert.equal(f.store.pending.get(session.id), pending)
            assert.deepEqual(pending.state, pendingBefore)
            f.store.db.exec(
                "CREATE TEMP TRIGGER fail_auto BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'auto-upgrade-sql'); END",
            )
            try {
                assert.throws(() => call('UpgradeOrnament', { u32: 60 }), /auto-upgrade-sql/)
            } finally {
                f.store.db.exec('DROP TRIGGER fail_auto')
            }
            assert.deepEqual(f.state(), before)
            assert.equal(session.syncCache, cache)
            assert.equal(f.store.pending.get(session.id), pending)
            assert.deepEqual(pending.state, pendingBefore)
            const id = f.protocol.byName.get('CSProtoUpgradeOrnament').id,
                handler = f.game.handlers.get(id)
            f.game.handlers.set(id, (c, r) => {
                const result = handler(c, r)
                createCustomOrnaments(c.tables, c.state, config.id, 1, () => 0)
                return result
            })
            const later = call('UpgradeOrnament', { u32: 60 })
                .filter((p) => p.id === 6029)
                .map(decode)
            assert.deepEqual(
                later.flatMap((d) => d.ornaments.map((r) => r.guid)),
                [60, 89],
                'a later revision retains the normal additional-grant sync',
            )
            assert.equal(f.state().ornaments.find((r) => r.guid === 60).lv, 12)
        } finally {
            f?.store.close()
            Date.now = previousNow
            const resolved = fs.realpathSync(directory)
            assert.equal(path.dirname(resolved), temporary)
            assert(path.basename(resolved).startsWith('luruka-ornament-auto-'))
            fs.rmSync(resolved, { recursive: true, force: true })
        }
    },
)

test('untracked or structurally changed bags retain their original full snapshot', () => {
    const bag = { items: [{ guid: '9007199254741007', itemid: 302025, itemnum: 0 }] }
    assert.equal(inventorySync(JSON.stringify(bag), bag), bag)
    assert.equal(inventorySync(structuredClone(bag.items), bag), bag)
    const extra = { ...bag, legacy: true }
    assert.equal(inventorySync(bag.items, extra), extra)
})

test('spending from a mutable pending bag never edits its borrowed predecessor', () => {
    const base = {
            player: {
                basic_info: { gold: 0 },
                sbag_infos: { items: [{ guid: '9007199254741007', itemid: 302025, itemnum: 10 }] },
            },
            home: {},
        },
        draft = queryDraft(base, true, true)
    spend(draft.state, new Map([[302025, 2]]), 0, 1800000000)
    assert.equal(base.player.sbag_infos.items[0].itemnum, 10)
    assert.equal(draft.state.player.sbag_infos.items[0].itemnum, 8)
})

test(
    'shared ornament publishing preserves current star and smelt removals before their ACKs',
    { timeout: 60000 },
    () => {
        const f = ornamentFixture('ornament-shared-publisher', { layoutVersion: 5 })
        try {
            const target = f.state().ornaments[0],
                donor = f.state().ornaments.at(-1),
                request = { target_guid: target.guid, material_guids: [donor.guid] },
                plan = ornamentStarPlan(f.tables, f.state(), request)
            f.store.transact(f.session.id, 0, (s) => grantRewards(f.tables, s, plan.costs))
            const star = f.call('OrnamentGradeUp', request),
                starUpdate = star
                    .filter((p) => p.id === 6029)
                    .map((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload))
            assert.equal(starUpdate.length, 1)
            assert(starUpdate[0].guid.includes(donor.guid))
            assert.equal(starUpdate[0].ornaments.find((r) => r.guid === target.guid).grade, 1)
            assert(star.findIndex((p) => p.id === 6029) < star.findIndex((p) => p.id === 6034))
            const item = f.state().ornaments.find((r) => r.guid !== target.guid),
                smelt = f.call('SmeltOrnament', { ornament_guid: [item.guid] }),
                updates = smelt
                    .filter((p) => p.id === 6029)
                    .map((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload))
            assert.equal(updates.length, 1)
            assert(updates[0].guid.includes(item.guid))
            assert(!updates[0].ornaments.some((r) => r.guid === item.guid))
            assert.equal(updates[0].smelt_num ?? 0, f.state().ornamentSmeltNum ?? 0)
            assert(smelt.findIndex((p) => p.id === 6029) < smelt.findIndex((p) => p.id === 10205))
        } finally {
            f.store.close()
        }
    },
)
