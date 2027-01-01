import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor, validatePlacement } from '../src/home-grid.js'
import { ErrorCode } from '../src/error-codes.js'
import { capturedBuildingLevels, savedShortcut } from '../src/home-building-bag.js'

test('current building bag levels select the owned tier, preserve legacy instances and roll back failed placement', () => {
    const f = petModelFixture('home-building-levels-current'),
        id = 140002
    try {
        f.call('EnterHome')
        let low, high
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted owned-stock checkpoint: two stored instances, plus one
            // never-placed reward. This does not simulate earning upgrades.
            grantRewards(f.tables, state, [{ itemtype: 13, itemid: id, itemnum: 3 }])
            const home = state.home
            low = home.nextBuildGuid++
            high = home.nextBuildGuid++
            ;(home.storedBuilds ??= []).push(
                { guid: low, build_id: id, build_type: 65, status: 1 },
                { guid: high, build_id: id, build_type: 65, build_level: 2, status: 1 },
            )
            state.homeRevision++
        })
        const syncId = f.protocol.byName.get('CSProtoHomeSync').id,
            replyId = f.protocol.byName.get('CSProtoBuildLocate').id,
            bag = (packets) =>
                packets
                    .filter((packet) => packet.id === syncId)
                    .flatMap((packet) => f.protocol.decode('cs.SCHomeSync', packet.payload).builds ?? [])
                    .find((row) => row.build_id === id)
        const initial = f.state(),
            entryBag = bag(f.call('EnterHome'))
        assert.deepEqual(entryBag.level_counts, [
            { level: 1, count: 2 },
            { level: 2, count: 1 },
        ])
        const level1 = { buildid: id, level: 1, unused_num: 2, used_num: 0 }
        const level2 = { buildid: id, level: 2, unused_num: 1, used_num: 0 }
        assert.deepEqual(entryBag.build_bag_item, [level1, level2])
        assert.deepEqual(capturedBuildingLevels({ ...entryBag, level_counts: [] }).level_counts, entryBag.level_counts)
        const belt = (packets) =>
            packets
                .filter((p) => p.id === syncId)
                .flatMap((p) => f.protocol.decode('cs.SCHomeSync', p.payload).shortcut_bars)
                .find((b) => b.type === 1)
        const typed = { type: 1, build_bag_item: [{ ...level1, unused_num: 999 }, {}, { ...level2, used_num: 99 }] }
        const updated = f.call('HomeShortcutChange', { shortcut_bar: [typed] })
        const selected = belt(updated)
        assert.equal(selected.build_bag_item.length, 32)
        assert.deepEqual(selected.item_id.slice(0, 3), [id, 0, id])
        assert.deepEqual(selected.build_bag_item.slice(0, 3), [level1, {}, level2])
        assert.deepEqual(f.state().home.inventory, initial.home.inventory)
        assert.deepEqual(
            f.state().home.shortcuts.find((b) => b.type === 1),
            savedShortcut(typed),
        )
        assert.throws(
            () => f.call('HomeShortcutChange', { shortcut_bar: [{ type: 1, build_bag_item: Array(65).fill({}) }] }),
            { code: ErrorCode.ShortcutBarArgInvalid },
        )
        assert.deepEqual(
            f.state().home.storedBuilds,
            initial.home.storedBuilds,
            'projection must not rewrite old instances',
        )
        const reorder = (item_id) => belt(f.call('HomeShortcutChange', { shortcut_bar: [{ type: 1, item_id }] }))
        assert.deepEqual(reorder([0, id, id]).build_bag_item.slice(0, 3), [{}, level1, level2])
        assert.deepEqual(reorder([id, 0, id]).build_bag_item.slice(0, 3), [level1, {}, level2])
        assert.deepEqual(f.state().home.inventory, initial.home.inventory)
        assert.equal(f.state().home.storedBuilds.find((row) => row.guid === low).build_level, undefined)
        const block = f.tables.find('home_block', 101),
            start = block.blockStartPos.split('|').map(Number),
            end = block.blockEndPos.split('|').map(Number)
        let locate
        search: for (let x = start[0]; x < end[0]; x++)
            for (let y = start[1]; y < end[1]; y++) {
                const candidate = { block_id: block.id, anchor: gridAnchor(x, y), direction: 0 }
                try {
                    validatePlacement(f.tables, f.state(), id, candidate)
                    locate = candidate
                    break search
                } catch (error) {
                    if (!/overlaps|outside home block/.test(error.message)) throw error
                }
            }
        assert(locate, 'one legal footprint is required; no gameplay matrix is dispatched')
        const request = { build_id: id, build_level: 2, locate },
            before = f.state()
        assert.throws(
            () => f.call('BuildLocate', { ...request, build_level: 3 }),
            (e) => e.code === ErrorCode.HomeBuildCannotLocate,
        )
        assert.throws(
            () => f.call('BuildLocate', { ...request, guid: low }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), before)
        const encode = f.protocol.encode
        f.protocol.encode = function (name, ...args) {
            if (name.replace(/^cs\./, '') === 'WorldMapHomeBuild') throw Error('injected placement codec failure')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => f.call('BuildLocate', request), /placement codec failure/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'instance choice, inventory and effects must roll back with the reply')
        const packets = f.call('BuildLocate', request),
            placed = f.protocol.decode('cs.WorldMapHomeBuild', packets.find((p) => p.id === replyId).payload)
        assert.equal(placed.guid, high, 'a level2 request must not deploy the first stored level1 instance')
        assert.equal(placed.build_level, 2)
        assert.deepEqual(bag(packets).level_counts, [{ level: 1, count: 2 }])
        assert.deepEqual(bag(packets).build_bag_item, [level1, { ...level2, used_num: 1, unused_num: 0 }])
        assert.equal(belt(packets).build_bag_item[2].unused_num, 0)
        assert(packets.findIndex((p) => p.id === syncId) < packets.findIndex((p) => p.id === replyId))
        assert.equal(f.state().home.inventory.find((row) => row.build_id === id).used_num, 1)
        const restored = bag(f.call('BuildUnlocate', { guid: high }))
        assert.deepEqual(restored.level_counts, entryBag.level_counts)
        assert.equal(f.state().home.storedBuilds.find((row) => row.guid === high).build_level, 2)
        const legacy = f.call('BuildLocate', { ...request, build_level: 0, guid: low }),
            legacyReply = f.protocol.decode('cs.WorldMapHomeBuild', legacy.find((p) => p.id === replyId).payload)
        assert.equal(legacyReply.guid, low)
        assert.equal(legacyReply.build_level, 1, 'the direct6105 reply must agree with the current6102 projection')
        assert.equal(f.state().home.builds.find((row) => row.guid === low).build_level, undefined)
        assert.deepEqual(bag(f.call('BuildUnlocate', { guid: low })).level_counts, entryBag.level_counts)
        const again = f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(belt(again).build_bag_item.slice(0, 3), [level1, {}, level2])
        assert.deepEqual(bag(f.call('EnterHome')).level_counts, entryBag.level_counts)
        assert.equal(f.state().home.inventory.find((row) => row.build_id === id).total_num, 3)
    } finally {
        f.store.close()
    }
})
