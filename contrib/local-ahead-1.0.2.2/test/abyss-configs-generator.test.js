import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { abyssTables, abyssReachableDungeons, abyssRoute } from '../src/abyss-catalog.js'
import { abyssBattlePlan } from '../src/abyss-battle-config.js'
import { deriveRoutesConfig, deriveElements, selftest } from '../scripts/abyss-configs.js'

const cfg = configuration(),
    external = new Tables(cfg.tables),
    tables = abyssTables(external),
    read = (name) => JSON.parse(fs.readFileSync(new URL('../configs/' + name, import.meta.url), 'utf8'))

test('abyss LOCAL configs equal the generator output and every reachable route satisfies the runtime battle contract', () => {
    const routes = read('abyss-routes.json'),
        elements = read('abyss-elements.json'),
        arena = read('npc-arena-elements.json'),
        dungeons = abyssReachableDungeons(tables)
    assert.deepEqual(routes, deriveRoutesConfig(tables, routes), 'abyss-routes.json is stale; run scripts/abyss-configs.js --apply')
    assert.deepEqual(elements, deriveElements(tables, arena), 'abyss-elements.json is stale; run scripts/abyss-configs.js --apply')
    assert.equal(routes.routes.length, dungeons.length)
    assert.equal(
        routes.routes.some((route) => !dungeons.includes(route.dungeon_id)),
        false,
        'retired abbys_level rows must not be routed',
    )
    for (const id of dungeons) {
        abyssRoute(tables, id)
        abyssBattlePlan(tables, id)
    }
})
test('abyss generator self-test rejects a tampered roster, a missing element and an unknown season level', () => {
    assert.equal(selftest(tables, read('npc-arena-elements.json')), true)
})
