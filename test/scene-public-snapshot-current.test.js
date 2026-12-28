import test from 'node:test'
import assert from 'node:assert/strict'
import { queryDraft } from '../src/query-draft.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { watchAchievementWrites, checkAchievementWrites } from '../src/achievement-write-sources.js'
import { acceptAchievementSources, pendingAchievementSources } from '../src/dirty-rows.js'

test('one-pass scene proofs keep unrelated writes, branch replacement and key order on the full-save path', () => {
    const base = {
            worldObjectAoi: { agents: {} },
            combat: { map_id: 100, entities: {}, enemyActivations: {}, nextEnemyGeneration: 1 },
            legacy: { retained: true },
        },
        draft = queryDraft(base, true, true),
        except = new Set(['worldObjectAoi']),
        nested = new Map([['combat', new Set(['enemyActivations', 'nextEnemyGeneration'])]])
    assert.deepEqual([...draft.changesWithin(except, nested)], [])
    const combat = draft.state.combat
    combat.enemyActivations.one = { generation: 1 }
    combat.nextEnemyGeneration++
    assert.deepEqual([...draft.changesWithin(except, nested)], ['combat'])
    assert.deepEqual(base.combat.enemyActivations, {})
    combat.entities.one = { hp: 1 }
    assert.equal(draft.changesWithin(except, nested), undefined, 'a held reference is checked again')
    delete combat.entities.one
    assert.deepEqual([...draft.changesWithin(except, nested)], ['combat'])
    draft.state.legacy.retained = false
    assert.equal(draft.changesWithin(except, nested), undefined)
    draft.state.legacy.retained = true
    draft.state.combat = structuredClone(combat)
    assert.equal(draft.changesWithin(except, nested), undefined, 'replaced branches have no private nested proof')
    draft.state.combat = combat
    const legacy = draft.state.legacy
    delete draft.state.legacy
    draft.state.legacy = legacy
    assert.deepEqual([...draft.changesWithin(except, nested)], ['combat'])
    const world = draft.state.worldObjectAoi
    delete draft.state.worldObjectAoi
    draft.state.worldObjectAoi = world
    assert.equal(draft.changesWithin(except, nested), undefined, 'root order retains the original fallback')
})

test('grouped public observers preserve every source and notice later mutations through retained aliases', () => {
    const state = {
            player: { basic_info: { id: 1 }, heros_info: { heros: [{ guid: '100', lv: 1 }] } },
            home: { builds: [{ guid: 1 }], ranches: {}, productionProgress: { value: 0 } },
            achievements: { entries: {} },
        },
        tables = {},
        reset = () => acceptAchievementSources(state, tables, 1, new Map()),
        dirty = () => pendingAchievementSources(state, tables, 1, new Map(), true)
    reset()
    const finish = watchAchievementWrites(state)
    try {
        const heroes = state.player.heros_info.heros,
            home = state.home
        heroes[0].lv++
        home.builds.push({ guid: 2 })
        home.productionProgress.value++
        checkAchievementWrites(state)
        for (const source of [
            'hero-roster',
            'ornaments',
            'building-placement',
            'home-precise-station',
            'production',
            'production-category',
            'cooking-variety',
        ])
            assert(dirty().has(source), source)
        reset()
        checkAchievementWrites(state)
        assert.equal(dirty().size, 0)
        home.ranches.one = { count: 1 }
        heroes[0].lv++
        checkAchievementWrites(state)
        assert(dirty().has('home-precise-station'))
        assert(dirty().has('hero-roster'))
        assert(dirty().has('ornaments'))
        assert(!dirty().has('building-placement'))
        assert(!dirty().has('production'))
    } finally {
        finish()
    }
})

test('playable enemy definitions retain the read-only snapshot and still resolve current table HP', () => {
    const tables = new Tables(configuration().tables),
        pack = tables.get('enemy_pack').find((row) => row.levelPolicy === 2 && tables.find('enemy', row.enemyId)),
        id = ((7n << 56n) | 1n).toString(),
        base = {
            world: { map_id: 100 },
            playableEnemies: { '100:one': { entities: [{ uuid: id, config_id: pack.id, container: 1 }] } },
        },
        draft = queryDraft(base, true, true),
        before = structuredClone(base),
        definition = enemyDefinition(tables, draft.state, id)
    assert(definition?.max_hp > 0)
    assert.equal(definition.pack_id, pack.id)
    assert(draft.borrowed('playableEnemies'), 'a definition read must not detach the full saved roster')
    assert.deepEqual(base, before)
    assert.deepEqual(definition, enemyDefinition(tables, structuredClone(base), id))
})
