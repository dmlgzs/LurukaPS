import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'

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
