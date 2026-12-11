import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'

test('ordinary10705 shares its solo route read without a second membership table query', () => {
    const f = hitSpFixture('combat-team-read-current'),
        service = f.game.teamV2
    try {
        f.hit({ param: '9837213637' }) // Establish the real actor and first damage observers.
        const counters = {},
            saved = []
        for (const [name, statement] of [
            ['projection', service.battleRoutingByPlayer],
            ['member', service.memberIndexByPlayer],
            ['route', service.runs.routingVersion],
        ]) {
            const get = statement.get
            counters[name] = 0
            statement.get = function (...args) {
                counters[name]++
                return get.apply(this, args)
            }
            saved.push(() => {
                statement.get = get
            })
        }
        try {
            const before = f.state().combat.entities[f.targets[0]].hp
            f.hit({ param: '9837213638' })
            assert.equal(f.state().combat.entities[f.targets[0]].hp, before - 1)
            assert.deepEqual(counters, { projection: 1, member: 0, route: 0 })
            f.hit({ param: '9837213639' })
            assert.deepEqual(counters, { projection: 2, member: 0, route: 0 }, 'next request reads a fresh projection')
        } finally {
            for (const restore of saved) restore()
        }
    } finally {
        f.close()
    }
})
