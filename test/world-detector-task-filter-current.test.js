import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { initializeWorldDailyCollections } from '../src/world-daily-collections.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

test('current11075 distinguishes include-task0 and exclude-task1 without leaking inactive/completed targets or charging failed searches', () => {
    const f = petModelFixture('world-detector-task-filter-current'),
        world = new WorldObjectCatalog(f.tables),
        item = 1800006,
        map = 100
    try {
        assert.equal(f.tables.find('common_item', item).useFunction, '100|2')
        const rows = world.get('worldmap_' + map),
            eligible = rows.filter(
                (row) =>
                    !row.referObject &&
                    row.expandId > 0 &&
                    !row.appearCond &&
                    !row.disappearCond &&
                    world.find('world_spawner', row.spawnerId)?.objectType === 101,
            ),
            story = eligible.find((row) => row.isstory > 0),
            source = world.object(map, story.id),
            ordinary = eligible.find(
                (row) =>
                    !row.isstory &&
                    ['x', 'y', 'z'].some((axis) => world.object(map, row.id).pos[axis] !== source.pos[axis]),
            )
        assert(story && ordinary, 'two actual current track2 objects are required')
        const stock = () =>
                f
                    .state()
                    .player.sbag_infos.items.filter((row) => row.itemid === item)
                    .reduce((n, row) => n + row.itemnum, 0),
            entry = f.protocol.byName.get('CSProtoFindUnCompletedWorldObj'),
            decode = (packets) => f.protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload),
            search = (filter) => f.call('FindUnCompletedWorldObj', { item_id: item, filter })
        f.store.transact(f.session.id, 0, (state) => {
            state.tasks = []
            Object.assign(
                state.world,
                f.tables.position(f.tables.get('world_borthpos').find((point) => point.cityId === map)),
            )
            state.world.pos = { ...source.pos }
            grantRewards(f.tables, state, [{ itemtype: 3, itemid: item, itemnum: 5 }])
            // Activation and location checkpoints only; no full quest or
            // challenge is simulated. Other map objects are explicitly inactive.
            state.worldObjects = Object.fromEntries(
                rows.map((row) => [map + ':' + row.id, { obj_id: row.id, active: false, complete: false }]),
            )
            state.worldObjects[map + ':' + story.id].active = true
            state.worldObjects[map + ':' + ordinary.id].active = true
            state.playableFinishes = {}
            // Schedule the synthetic inactive gathering rows before taking
            // the snapshot, just as a login would for an existing world.
            initializeWorldDailyCollections(f.tables, state, f.game.clock())
        })
        const originalWorld = structuredClone(f.state().worldObjects)
        assert.equal(decode(search(1)).obj_id, ordinary.id, 'exclude mode must populate its own cache first')
        assert.equal(stock(), 4)
        const before = f.state(),
            encode = f.protocol.encode
        f.protocol.encode = function (name, ...args) {
            if (name.replace(/^cs\./, '') === entry.rsp.replace(/^cs\./, ''))
                throw Error('injected detector filter codec failure')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => search(0), /detector filter codec failure/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const included = search(0)
        assert.equal(decode(included).obj_id, story.id, 'include mode must admit the nearer active task object')
        assert.equal(stock(), 3)
        assert(included.findIndex((p) => p.id === 5008) < included.findIndex((p) => p.id === entry.id))
        assert.deepEqual(f.state().worldObjects, originalWorld, 'search is not completion or pickup')
        const invalid = f.state()
        assert.throws(
            () => search(2),
            (e) => e.code === ErrorCode.ParamError,
        )
        assert.deepEqual(f.state(), invalid)
        f.store.transact(f.session.id, 0, (state) => {
            state.worldObjects[map + ':' + ordinary.id].active = false
        })
        assert.equal(decode(search(1)).obj_id, 0, 'an include cache must not contaminate exclude mode')
        assert.equal(stock(), 3)
        // Local native search sends6030 without a target/filter; its callback
        // uses the cached local target. Either legal native mode must be usable.
        const used = f.call('UseItem', { itemid: item, num: 1, args: [] }),
            useEntry = f.protocol.byName.get('CSProtoUseItem')
        assert.deepEqual(f.protocol.decode(useEntry.rsp, used.find((p) => p.id === useEntry.id).payload).rewards, [])
        assert.equal(stock(), 2)
        f.store.transact(f.session.id, 0, (state) => {
            state.worldObjects[map + ':' + story.id].active = false
        })
        assert.equal(decode(search(0)).obj_id, 0)
        assert.equal(stock(), 2)
        f.store.transact(f.session.id, 0, (state) => {
            state.worldObjects[map + ':' + story.id].active = true
            state.playableFinishes[story.expandId] = { play_id: story.expandId, map_id: map, score: 0, reward_info: 0 }
        })
        assert.equal(decode(search(0)).obj_id, 0, 'a finished task challenge is not another detector target')
        assert.equal(stock(), 2)
    } finally {
        f.store.close()
    }
})
