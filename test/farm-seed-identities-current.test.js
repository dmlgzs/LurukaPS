import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { ensureHomeFarmHouses } from '../src/home.js'
import { gridAnchor } from '../src/home-grid.js'
import { ErrorCode } from '../src/error-codes.js'

test('current seed deposit stays uint32-addressable and legacy truncated reorder preserves full identities through rollback and cold login', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        name = 'farm-seed-identities-current',
        high = 0x100000000n
    let session = {},
        sequence = 1
    const call = (name, request = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: sequence++,
                payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        house = () => state().home.builds.find((row) => row.guid === 20),
        bag = (id) =>
            state()
                .player.sbag_infos.items.filter((row) => row.itemid === id)
                .reduce((n, row) => n + row.itemnum, 0),
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        encode = protocol.encode
    try {
        call('EnterGame', { open_id: name })
        assert.equal(state().starterProfile.mode, 'normal')
        assert.equal(state().pets.length, 0)
        const definition = tables
                .get('home_building')
                .find((row) =>
                    tables
                        .get('home_building_group')
                        .some((group) => group.groupId === row.groupId && group.type === 16),
                ),
            seedItems = [310001, 310002]
        assert(definition)
        for (const id of seedItems) {
            const item = tables.find('common_item', id),
                seed = item && tables.find('home_seeds', item.subId)
            assert.equal(item?.type, 310)
            assert.equal(seed?.harvestType, 1)
        }
        store.transact(session.id, 0, (s) => {
            // Trusted post-main ownership checkpoint; no story or worker replay.
            s.player.basic_info.lv = 30
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1 }]
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            s.home.builds.push({
                guid: 20,
                build_id: definition.id,
                build_type: 16,
                status: 1,
                locate: { block_id: 101, anchor: gridAnchor(-50, -10), direction: 0 },
            })
            ensureHomeFarmHouses(tables, s)
            s.nextItemGuid = String(high + 7n)
            grantRewards(
                tables,
                s,
                seedItems.map((id) => ({ itemtype: 3, itemid: id, itemnum: 4 })),
            )
        })
        call('EnterHome', { creator_id: session.id })
        const bagGuids = state().player.sbag_infos.items.map((row) => row.guid),
            counter = state().nextItemGuid,
            deposit = call('QuickOperateSeedStore', {
                build_guid: 20,
                items: seedItems.map((id) => ({ itemtype: 3, itemid: id, itemnum: 2 })),
            })
        const stored = house().auto_info.seeds
        assert.equal(stored.length, 2)
        assert(
            stored.every((row) => BigInt(row.guid) > 0n && BigInt(row.guid) <= 0xffffffffn),
            'new warehouse GUIDs fit current6155',
        )
        assert.equal(new Set(stored.map((row) => row.guid)).size, 2)
        assert(stored.every((row) => !bagGuids.includes(row.guid)))
        assert.equal(state().nextItemGuid, counter, 'do not rewind the general uint64 inventory counter')
        assert(deposit.some((packet) => packet.id === 5008))
        const home = deposit.filter((packet) => packet.id === 6102).map(decode)
        assert(
            home.some((value) => value.home_builds.some((row) => row.guid === 20 && row.auto_info.seeds.length === 2)),
        )
        assert.deepEqual(seedItems.map(bag), [2, 2])

        // The pre-fix allocator could publish these valid uint64 identities.
        // Current UI's conv.u4 sends100/200, while withdrawal retains uint64.
        const legacy = [String(high + 100n), String(high + 200n)]
        store.transact(session.id, 0, (s) => {
            s.home.builds
                .find((row) => row.guid === 20)
                .auto_info.seeds.forEach((row, i) => {
                    row.guid = legacy[i]
                })
            s.homeRevision = (s.homeRevision || 0) + 1
        })
        const before = state(),
            disk = sql(),
            request = { build_guid: 20, guid: 100, target_guid: 200 },
            homeType = protocol.byId.get(6102).rsp
        protocol.encode = function (type, ...args) {
            if (type === homeType) throw Error('seed-reorder-home-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('ExchangeSeedLoc', request), /seed-reorder-home-codec/)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        protocol.encode = encode
        const moved = call('ExchangeSeedLoc', request)
        assert.deepEqual(
            house().auto_info.seeds.map((row) => row.guid),
            [...legacy].reverse(),
        )
        assert(moved.some((packet) => packet.id === 6155))
        assert(
            moved
                .filter((packet) => packet.id === 6102)
                .map(decode)
                .some((value) =>
                    value.home_builds.some((row) => row.guid === 20 && row.auto_info.seeds[0].guid === legacy[1]),
                ),
        )
        assert.deepEqual(seedItems.map(bag), [2, 2])
        call('OperateSeedStorehouse', {
            build_guid: 20,
            operate_type: 2,
            seed: { itemtype: 3, itemid: seedItems[0], itemnum: 1, guid: legacy[0] },
        })
        assert.deepEqual(seedItems.map(bag), [3, 2])
        assert.equal(house().auto_info.seeds.find((row) => row.guid === legacy[0]).itemnum, 1)

        store.transact(session.id, 0, (s) => {
            s.home.builds.find((row) => row.guid === 20).auto_info.seeds[0].guid = String(2n * high + 100n)
        })
        const ambiguous = state(),
            ambiguousSql = sql()
        assert.throws(
            () => call('ExchangeSeedLoc', request),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(state(), ambiguous, 'never select one of two colliding legacy aliases')
        assert.deepEqual(sql(), ambiguousSql)
        store.transact(session.id, 0, (s) => {
            s.home.builds.find((row) => row.guid === 20).auto_info.seeds[0].guid = legacy[1]
        })
        const identities = house().auto_info.seeds.map((row) => ({ ...row }))
        session = {}
        const login = call('EnterGame', { open_id: name })
        assert.deepEqual(house().auto_info.seeds, identities)
        assert.deepEqual(seedItems.map(bag), [3, 2])
        assert.equal(state().nextItemGuid, counter)
        for (const packet of [...deposit, ...moved, ...login]) decode(packet)
    } finally {
        protocol.encode = encode
        store.close()
    }
})
