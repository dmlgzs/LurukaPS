import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { ErrorCode } from '../src/error-codes.js'

test('6102 zero field types recover from building IDs on import and on the next login of an older copy', (t) => {
    const f = petModelFixture('home-import-fields')
    t.after(() => f.store.close())
    const { tables, protocol, game } = f
    const field = (guid, build_id, build_type) => ({
        guid,
        build_id,
        build_type,
        status: 1,
        locate: { block_id: 102, anchor: gridAnchor(-40 + (guid - 100) * 2, 10), direction: 0 },
        crop_info: { field_type: 0, water_num: 0, water_max: 0, is_fixed: true },
    })
    const frames = [
        ...f.entryPackets,
        game.packet(6102, { home_builds: [field(100, 20161, 15), field(101, 20331, 19)] }),
    ]
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    const openId = 'restored-fields'
    const { state, uid } = captureState({ tables, game, capture, openId, now: 1800000000 })
    const crop = (s, id) => s.home.builds.find((b) => b.guid === id).crop_info
    assert.equal(crop(state, 100).field_type, 1)
    assert.equal(crop(state, 101).field_type, 3)
    assert.equal(crop(state, 101).water_max, 360)
    // Simulate an older import where the zero fields are already on disk.
    Object.assign(crop(state, 100), { field_type: 0, water_max: 0 })
    crop(state, 101).water_num = 42
    f.store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const session = {}
    const call = (n, d) => f.call(n, d, session)
    const login = call('EnterGame', { open_id: openId })
    const home = protocol.decode(protocol.byId.get(6102).rsp, login.find((p) => p.id === 6102).payload)
    const plot = home.home_builds.find((b) => b.guid === 100).crop_info
    assert.deepEqual([plot.field_type, plot.water_max, plot.is_fixed], [1, 360, true])
    const saved = () => f.store.load(session.id).state
    assert.equal(crop(saved(), 101).water_num, 42)
    assert(!saved().home.reclamationProgress)
    f.store.transact(session.id, 0, (s) => {
        s.world.map_id = Number(tables.get('game').find((row) => row.title === 'HOME_ID').value)
        grantRewards(tables, s, [{ itemtype: 3, itemid: 310001, itemnum: 1 }])
    })
    const plant = (seed_id) => call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id }] })
    const restricted = tables.get('common_item').find((item) => item.type === 310 && item.subId === 58)
    assert.throws(() => plant(restricted.id), { code: ErrorCode.HomeFieldTypeDismatch })
    plant(310001)
    assert.equal(crop(saved(), 100).seed_id, 1)
    assert.equal(crop(saved(), 100).is_fixed, true)
})
