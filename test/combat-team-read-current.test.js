import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'

test('ordinary10705 reads its committed solo route from memory without metadata queries', () => {
    const f = hitSpFixture('combat-team-read-current'),
        service = f.game.teamV2
    try {
        f.hit({ param: '9837213637' }) // Establish the real actor and first damage observers.
        const counters = {},
            saved = []
        for (const [name, statement, method = 'get'] of [
            ['projection', service.battleRoutingByPlayer],
            ['member', service.memberIndexByPlayer],
            ['route', service.runs.routingVersion],
            ['revision', service.routeIndex.revision],
            ['memberSnapshot', service.routeIndex.memberRows, 'all'],
        ]) {
            const get = statement[method]
            counters[name] = 0
            statement[method] = function (...args) {
                counters[name]++
                return get.apply(this, args)
            }
            saved.push(() => {
                statement[method] = get
            })
        }
        try {
            const before = f.state().combat.entities[f.targets[0]].hp
            f.hit({ param: '9837213638' })
            assert.equal(f.state().combat.entities[f.targets[0]].hp, before - 1)
            assert.deepEqual(counters, { projection: 0, member: 0, route: 0, revision: 0, memberSnapshot: 0 })
            f.hit({ param: '9837213639' })
            assert.deepEqual(
                counters,
                { projection: 0, member: 0, route: 0, revision: 0, memberSnapshot: 0 },
                'the next unchanged request also performs no SQL metadata lookup',
            )
        } finally {
            for (const restore of saved) restore()
        }
    } finally {
        f.close()
    }
})
