import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { officialCapture } from './helpers/official-capture.js'
import { journeySnapshot, observeJourney, journeyModel, journeyPoints } from '../src/journey.js'
import { recordHomeSaleIncome } from '../src/home-sale-income-progress.js'
import { homeExchangeCurrency } from '../src/home-exchange-currency.js'

function imported(f, frames) {
    const { protocol, tables, game } = f
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    return captureState({ tables, game, capture, openId: 'imported-journey', now: game.clock() }).state
}

test('11880 retains verified sale progress once across milestones and keeps earned display counts separate from points', (t) => {
    const f = petModelFixture('journey-import-sales')
    t.after(() => f.store.close())
    const { game, tables } = f,
        now = game.clock()
    const target = (target_id, condition_id, condition_val, target_reward_status = 0) => ({
        target_id,
        target_progress: [{ condition_id, condition_val }],
        target_reward_status,
    })
    const frames = f.entryPackets.filter((p) => p.id !== 11880)
    frames.push(
        game.packet(11880, {
            reward_index: 1,
            journey_target: [target(2030505, 16074, 1440), target(4060013, 12040, 4, 2)],
        }),
        game.packet(11880, {
            reward_index: 3,
            journey_target: [target(2030506, 16074, 1440), target(4060013, 12040, 0), target(4060003, 12046, 12, 2)],
        }),
        game.packet(11880, { reward_index: 0, journey_target: [target(2030505, 12046, 9999)] }),
    )
    const s = imported(f, frames)
    const recompute = () => observeJourney(tables, s, undefined, now)
    recompute()
    assert.equal(s.journey.pointMask, 3)
    assert.equal(s.journey.targets[2030505].value, 1440)
    assert.equal(s.journey.targets[2030506].value, 1440)
    assert.equal(s.journey.targets[4060013].value, 1)
    assert.equal(s.journey.targets[4060003].value, 10)
    const wire = journeySnapshot(tables, s, now)
    const shown = (id) => wire.journey_target.find((r) => r.target_id === id).target_progress[0].condition_val
    assert.deepEqual([shown(4060013), shown(4060003)], [4, 12])
    const points = journeyPoints(journeyModel(tables), s)
    assert.equal(points, 4)
    assert(!s.homeExchange?.saleIncome)
    const currency = homeExchangeCurrency(tables).resourceID
    const wallet = structuredClone(s.player.attr_infos)
    s.homeExchange ??= {}
    recordHomeSaleIncome(s, currency, [{ itemtype: 10, itemid: currency, itemnum: 8560 }])
    recompute()
    recompute()
    assert(s.journey.targets[2030505].complete)
    assert(!s.journey.targets[2030505].claimed)
    assert.equal(s.journey.targets[2030506].value, 10000)
    assert.equal(s.homeExchange.saleIncome.total, '8560')
    assert.deepEqual(s.player.attr_infos, wallet)
    assert.equal(journeyPoints(journeyModel(tables), s), points)
})
