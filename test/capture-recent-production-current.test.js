import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { recentProduction } from '../src/recent-production.js'

test('6102 import keeps explicit station history without crediting claims or synthesizing jobs', (t) => {
    const f = petModelFixture('recent-copy')
    t.after(() => f.store.close())
    const { tables, game, protocol } = f
    const frames = f.call('EnterGame', { open_id: f.name }, {})
    const guid = f.state().home.builds.find((row) => row.build_id === 10000).guid
    const recent = (...products) => game.packet(6102, { recent_products: [{ type: 2, products }] })
    const first = { build_id: guid, product_id: 302001 },
        second = { build_id: guid, product_id: 600007 }
    const restore = () =>
        captureState({
            tables,
            game,
            capture: readCapture(protocol, officialCapture(protocol, frames).join('\n')),
            openId: 'recent-target',
            now: game.clock(),
        })
    const base = restore().state.home
    frames.push(
        recent(first, second),
        recent(second, { ...first, build_id: 999999 }, { ...first, product_id: 999999999 }),
    )
    const { state, skipped } = restore()
    assert.deepEqual(recentProduction(tables, state.home), [{ type: 2, products: [second, first] }])
    assert.ok(skipped.some((text) => text.startsWith('2 条最近制作')))
    assert.deepEqual(state.home.craftCounts, base.craftCounts)
    assert.deepEqual(state.home.productionJobs, base.productionJobs)
    assert.deepEqual(state.home.inventory, base.inventory)
})
