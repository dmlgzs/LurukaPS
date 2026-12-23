import test from 'node:test'
import assert from 'node:assert/strict'
import { RequestWork } from '../src/request-work.js'
import { RequestEffects } from '../src/request-effects.js'
import { queryDraft, readDraftField, aliasQueryDraft } from '../src/query-draft.js'
import {
    requestWriteDraft,
    bindRequestWrites,
    flushRequestWrites,
    requestRuntimePaths,
    requestRuntimeChanged,
} from '../src/request-writes.js'
import { putWorld, worldView } from '../src/world-object-draft.js'
import { petView } from '../src/roster-draft.js'
import { publishRows } from '../src/dirty-rows.js'
import { requestWritePaths } from '../src/entity-layout.js'

test('native runtime publication keeps only written branches plus declared process-cache changes', () => {
    const heroes = Object.freeze([Object.freeze({ guid: '11', lv: 2 })]),
        ranches = Object.freeze([]),
        cached = Object.freeze({ source: 1 }),
        base = {
            player: { heros_info: { heros: heroes } },
            home: { productionWork: { settledAt: 0 }, ranches },
            world: { pos: { x: 0, y: 0, z: 0 } },
            combat: { energyUpdatedAtMs: 0, cached },
        },
        draft = queryDraft(base, true, true),
        state = requestWriteDraft(draft.state, { read: readDraftField, alias: aliasQueryDraft }),
        work = new RequestWork({
            owner: 1,
            revision: 0,
            read: (source, key) =>
                source === '@state'
                    ? Object.freeze({ value: key.split('.').reduce((v, k) => v?.[k], base) })
                    : source === 'home'
                      ? Object.freeze({ productionWork: base.home.productionWork })
                      : undefined,
        })
    bindRequestWrites(
        state,
        work,
        () => {},
        (path) => !path.startsWith('combat.'),
    )
    void state.player.heros_info.heros
    void state.home.ranches
    state.world.pos = { x: 1, y: 0, z: 0 }
    state.home.productionWork = { settledAt: 1 }
    state.combat.energyUpdatedAtMs = 7
    flushRequestWrites(state)
    work.patch('home', 'head', { productionWork: state.home.productionWork })
    const writes = requestWritePaths(work.changes().rows),
        next = draft.projection(true, [...writes, ...requestRuntimePaths(state)])
    assert.equal(requestRuntimeChanged(state), true)
    assert.deepEqual(requestRuntimePaths(state), ['combat.energyUpdatedAtMs'])
    assert(!writes.includes('combat.energyUpdatedAtMs'), 'process cache is excluded from the storage journal')
    assert.equal(next.player, base.player, 'read-only hero access cannot invalidate roster caches')
    assert.equal(next.home.ranches, ranches)
    assert.equal(next.combat.cached, cached)
    assert.equal(next.home.productionWork.settledAt, 1)
    assert.equal(next.combat.energyUpdatedAtMs, 7)
    assert.equal(next.world.pos.x, 1)
    assert.equal(base.world.pos.x, 0)
    assert.equal(base.home.productionWork.settledAt, 0)
    assert.equal(base.combat.energyUpdatedAtMs, 0)
})
import { group, readGroup } from '../src/handlers/common.js'

test('formation reads retain shared views while explicit edits remain private', () => {
    const formation = Object.freeze({ id: 1, control: '11' }),
        groups = Object.freeze([Object.freeze({ type: 1, cur_group: 1, groups: Object.freeze([formation]) })]),
        base = { player: { group_mgrs: groups } },
        draft = queryDraft(base, true, true)
    assert.equal(readGroup(draft.state), formation)
    assert.equal(draft.projection(true).player, base.player)
    group(draft.state).control = '22'
    assert.equal(readGroup(draft.state).control, '22')
    assert.equal(formation.control, '11')
    assert.notEqual(draft.projection(true).player.group_mgrs, groups)
})

test('changing battle values preserves the permanent hero roster and unrelated header views', () => {
    const heroes = Object.freeze([Object.freeze({ guid: '11', lv: 2 })]),
        future = Object.freeze({ retained: 1 }),
        base = { player: { heros_info: { heros: heroes, battle_infos: [{ hero_id: '11', sp: 0 }], future } } },
        draft = queryDraft(base, true, true)
    draft.state.player.heros_info.battle_infos[0].sp = 7
    const next = draft.projection(true)
    assert.equal(next.player.heros_info.heros, heroes)
    assert.equal(next.player.heros_info.future, future)
    assert.equal(next.player.heros_info.battle_infos[0].sp, 7)
    assert.equal(base.player.heros_info.battle_infos[0].sp, 0)
    draft.state.player.heros_info.heros[0].lv = 3
    assert.equal(heroes[0].lv, 2)
    assert.equal(draft.projection(true).player.heros_info.heros[0].lv, 3)
})

test('native header writes preserve readonly views, final row edits and hierarchical condition inputs', () => {
    const objects = Object.freeze({ '100:1': Object.freeze({ obj_id: 1, active: true }) }),
        pets = Object.freeze([]),
        base = { world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } }, worldObjects: objects, pets }
    publishRows(objects)
    publishRows(pets)
    const draft = queryDraft(base, true, true),
        state = requestWriteDraft(draft.state, { read: readDraftField, alias: aliasQueryDraft }),
        work = new RequestWork({
            owner: 1,
            revision: 0,
            read: (source, key) =>
                source === '@state'
                    ? Object.freeze({ value: key.split('.').reduce((v, k) => v?.[k], base) })
                    : source === 'worldObjects'
                      ? base.worldObjects[key]
                      : undefined,
        }),
        hits = []
    bindRequestWrites(state, work, () => {})
    assert.equal(worldView(state), objects)
    assert.equal(petView(state), pets)
    assert.deepEqual(structuredClone(state.world.pos), { x: 1, y: 2, z: 3 })
    assert.equal(flushRequestWrites(state), false, 'reads must not produce notices')
    state.world.pos = { x: 9, y: 2, z: 3 }
    const row = putWorld(state, '100:1', { obj_id: 1, active: false })
    row.complete = true
    flushRequestWrites(state)
    assert.equal(work.get('worldObjects', '100:1').complete, true, 'capture final caller-owned row contents')
    assert.equal(base.worldObjects['100:1'].active, true)
    const effects = new RequestEffects([
        {
            id: 'map',
            reads: [
                { source: '@state', key: 'world', test: (r) => r.before?.value?.map_id !== r.after?.value?.map_id },
            ],
            run: () => hits.push('map'),
        },
        {
            id: 'pose',
            reads: [{ source: '@state', key: 'world', test: (r) => r.before?.value?.pos !== r.after?.value?.pos }],
            run: () => hits.push('pose'),
        },
        { id: 'bag', reads: [{ source: 'player.sbag_infos.items' }], run: () => hits.push('bag') },
    ])
    effects.flush(work)
    assert.deepEqual(hits, ['pose'])
    state.world.map_id = 101
    flushRequestWrites(state)
    effects.flush(work)
    assert.deepEqual(hits, ['pose', 'map'])
    assert.equal(base.world.map_id, 100)
    assert.equal(worldView(state)['100:1'].complete, true)
    work.abort()
})
import { forkCombatJournal, sharesDamageJournal, effectRecord, writeEffect } from '../src/damage-journal.js'

test('runtime scene projections retain block journals without flattening their previous generation', () => {
    const ids = Array.from({ length: 2048 }, (_, i) => String(4294967295n + BigInt(i))),
        battle = forkCombatJournal(
            {
                elements: Object.fromEntries(ids.map((id) => [id, { cfg_id: 1, value: id }])),
                breakDamageElements: Object.fromEntries(ids.map((id) => [id, { snapshot: {}, value: id }])),
                serverBreakHurtReceipts: Object.fromEntries(ids.map((id) => [JSON.stringify([id]), true])),
                nextEnemyGeneration: 1,
            },
            false,
            true,
        ),
        base = { combat: battle },
        draft = queryDraft(base, true, true)
    draft.state.combat.nextEnemyGeneration = 2
    const next = draft.projection(true, ['combat.nextEnemyGeneration'])
    assert(sharesDamageJournal(battle, next.combat), 'a scene publication must preserve the existing block baseline')
    assert.equal(next.combat.nextEnemyGeneration, 2)
    assert.equal(battle.nextEnemyGeneration, 1)
    for (const key of ['elements', 'breakDamageElements', 'serverBreakHurtReceipts']) {
        assert.equal(typeof Object.getOwnPropertyDescriptor(next.combat, key).get, 'function')
        assert.equal(typeof Object.getOwnPropertyDescriptor(battle, key).get, 'function')
    }
    const changed = forkCombatJournal(next.combat, true)
    writeEffect(changed, ids[0], { cfg_id: 2 }, {})
    assert.equal(effectRecord(changed, ids[0]).cfg_id, 2)
    assert.equal(effectRecord(next.combat, ids[0]).cfg_id, 1)
    assert.equal(effectRecord(battle, ids[0]).cfg_id, 1)
    const removed = queryDraft(next, true, true)
    delete removed.state.combat.nextEnemyGeneration
    assert.equal(
        Object.hasOwn(removed.projection(true, ['combat.nextEnemyGeneration']).combat, 'nextEnemyGeneration'),
        false,
    )
})
