import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'
import { homeTotemAttributes } from '../src/home-totem.js'
import { gridAnchor } from '../src/home-grid.js'

test('6102 retains upgraded totems on import without activating unplaced stock', (t) => {
    const f = petModelFixture('import-stored-totem')
    t.after(() => f.store.close())
    const { game, protocol, tables } = f,
        id = 140002
    const levels = [
        { level: 1, count: 2 },
        { level: 2, count: 1 },
    ]
    const frames = f.entryPackets.map((p) => {
        if (p.id !== 6102) return p
        const data = protocol.decode(protocol.byId.get(6102).rsp, p.payload)
        data.builds.push(
            { build_id: id, total_num: 3, used_num: 0, unlock: false, level_counts: levels },
            { build_id: 140003, total_num: 1, used_num: 0, unlock: false, level_counts: [{ level: 2, count: 2 }] },
        )
        return game.packet(6102, data)
    })
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n')),
        openId = 'totem-reload'
    const { uid, state, skipped } = captureState({ tables, game, capture, openId, now: 1800000000 })
    assert(skipped.some((s) => s.includes('140003')))
    assert.equal(state.home.storedBuilds.length, 1)
    const high = state.home.storedBuilds[0]
    assert.equal(high.build_level, 2)
    assert(high.guid < state.home.nextBuildGuid)
    f.store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const peer = {},
        call = (name, request = {}) => f.call(name, request, peer)
    const login = call('EnterGame', { open_id: openId })
    const read = (frames, id) => protocol.decode(protocol.byId.get(id).rsp, frames.find((p) => p.id === id).payload)
    const bag = (frames) => read(frames, 6102).builds.find((row) => row.build_id === id)
    assert.deepEqual(bag(login).level_counts, levels)
    const bonus = () => homeTotemAttributes(tables, f.store.load(peer.id).state)
    assert.deepEqual([...bonus()], [[53, 40]])
    call('EnterHome')
    const placed = call('BuildLocate', {
        build_id: id,
        build_level: 2,
        locate: { block_id: 101, anchor: gridAnchor(-50, -25), direction: 0 },
    })
    assert.equal(read(placed, 6105).guid, high.guid)
    assert.deepEqual(bag(placed).level_counts, [levels[0]])
    assert.deepEqual(bag(call('BuildUnlocate', { guid: high.guid })).level_counts, levels)
    assert.deepEqual([...bonus()], [[53, 40]])
})

test('6102 retains verified type55 repairs and their outer hub identities on import and login', (t) => {
    const f = petModelFixture('import-repair-sites')
    t.after(() => f.store.close())
    const { game, protocol, tables } = f
    const site = (guid, point, build_id) => ({
        guid,
        build_type: 55,
        collect_build_data: { guid: point, build_id, start_time: 123, pet_guid: '12345', items: [] },
    })
    const frames = [
        ...f.entryPackets,
        game.packet(6102, { home_builds: [site(944, 9, 5130101), site(947, 35, 5220201), site(948, 9, 5130101)] }),
        game.packet(6102, {
            del_builds: [948],
            home_builds: [site(944, 9, 5130101), site(949, 18, 5220201), site(950, 13, 0)],
            home_hub: {
                pos_infos: [
                    {
                        build_type: 4,
                        builds: [
                            { pos: 0, build_guid: 947 },
                            { pos: 1, build_guid: 944 },
                        ],
                    },
                ],
            },
        }),
    ]
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n')),
        openId = 'restored-sites'
    const { uid, state, skipped } = captureState({ tables, game, capture, openId, now: 1800000000 })
    assert.deepEqual(Object.keys(state.home.worldCollections), ['9', '35'])
    assert(skipped.some((msg) => msg.includes('野外采集点 18')))
    assert.deepEqual(state.home.hubOrders[4], [947, 944])
    assert.equal(state.home.nextBuildGuid, 948)
    f.store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const peer = {}
    const login = f.call('EnterGame', { open_id: openId }, peer)
    const decode = (id) => protocol.decode(protocol.byId.get(id).rsp, login.find((p) => p.id === id).payload)
    const home = decode(6102)
    const points = home.home_builds.filter((b) => b.build_type === 55)
    assert.deepEqual(
        points.map((b) => [b.guid, b.collect_build_data.guid, b.collect_build_data.build_id]),
        [
            [944, 9, 5130101],
            [947, 35, 5220201],
        ],
    )
    assert(points.every((b) => b.collect_build_data.pet_guid === '0' && !b.collect_build_data.start_time))
    assert.deepEqual(
        home.home_hub.pos_infos.find((r) => r.build_type === 4).builds.map((row) => row.build_guid),
        [947, 944],
    )
    assert.equal(decode(5001).data.attr_infos.attrs.find((a) => a.attr_id === 700).extra_limit, '12000')
    const before = f.store.load(peer.id).state.player.sbag_infos
    f.call('CollectBuildCreate', { collect_id: 9 }, peer)
    assert.deepEqual(f.store.load(peer.id).state.player.sbag_infos, before)
})

test('6102 restores the login inventory, filling only missing hub buildings once after 9100', (t) => {
    const f = petModelFixture('collection-import')
    t.after(() => f.store.close())
    const { game, protocol, tables } = f
    const station = (guid, item_num) => ({
        guid,
        build_type: 24,
        build_id: 130011,
        status: 1,
        locate: { block_id: 101, anchor: 8323109 + guid, direction: 0 },
        collect_build_data: {
            guid,
            build_id: 130011,
            product_choose_id: 13001101,
            items: [{ item_type: 3, item_id: 300000, item_num }],
        },
    })
    const hub = (...guids) => ({
        pos_infos: [{ build_type: 1, builds: guids.map((build_guid, pos) => ({ build_guid, pos })) }],
    })
    const frames = [
        ...f.entryPackets,
        game.packet(6102, { home_builds: [station(81, 2), station(82, 3)], home_hub: hub(81, 82) }),
        game.packet(6102, {
            del_builds: [82],
            home_builds: [station(81, 4)],
            home_hub: {
                pos_infos: [
                    {
                        build_type: 1,
                        builds: [
                            { pos: 1, build_guid: 81 },
                            { pos: 0, build_guid: 83 },
                        ],
                    },
                ],
            },
        }),
    ]
    const lines = officialCapture(protocol, frames)
    const read = () => readCapture(protocol, lines.join('\n'))
    assert.match(
        read()
            .missing.map((row) => row.data)
            .join(),
        /家园里的 1 座建筑/,
    )
    const extra = (data) => officialCapture(protocol, [game.packet(6102, data)])[1]
    const late = extra({ home_builds: [station(81, 12), station(83, 6), station(90, 15)] })
    lines.push(extra({ del_builds: [83] }), late)
    assert.match(
        read()
            .missing.map((row) => row.data)
            .join(),
        /家园里的 1 座建筑/,
    )
    lines.splice(-2, 2, late, extra({ home_builds: [station(83, 18)] }))
    const capture = read()
    assert.deepEqual(capture.missing, [])
    const openId = 'captured-inventory'
    const { uid, state } = captureState({ tables, game, capture, openId, now: 1800000000 })
    assert(!state.home.builds.some((b) => b.guid === 82 || b.guid === 90))
    assert.deepEqual(state.home.hubOrders[1], [83, 81])
    f.store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const framesOut = f.call('EnterGame', { open_id: openId }, {})
    const home = protocol.decode(protocol.byId.get(6102).rsp, framesOut.find((p) => p.id === 6102).payload)
    const positions = home.home_hub.pos_infos.find((row) => row.build_type === 1).builds
    assert.deepEqual(
        positions.slice(0, 2).map((row) => [row.pos, row.build_guid]),
        [
            [0, 83],
            [1, 81],
        ],
    )
    assert.deepEqual(
        home.home_builds
            .filter((b) => [81, 82, 83, 90].includes(b.guid))
            .map((b) => [b.guid, b.collect_build_data.items[0].item_num]),
        [
            [81, 4],
            [83, 6],
        ],
    )
})
