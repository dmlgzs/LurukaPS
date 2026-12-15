import test from 'node:test'
import assert from 'node:assert/strict'
import { queryDraft, readDraftField } from '../src/query-draft.js'
import { watchAchievementWrites, checkAchievementWrites } from '../src/achievement-write-sources.js'
import { acceptAchievementSources, forkAchievementSources, pendingAchievementSources } from '../src/dirty-rows.js'

test('local domains detach only the accessed leaves and keep failed drafts private', () => {
    const base = {
        player: {
            basic_info: { gold: 1, detail_info: { count: 2 } },
            sbag_infos: { items: [{ guid: '1', itemnum: 3 }] },
        },
        home: { productionWork: { jobs: {}, settledAt: { n: '1', d: '1' } } },
        combat: { entities: { enemy: { hp: 10 } } },
    }
    const before = structuredClone(base)
    const first = queryDraft(base, false, true)
    assert.equal(first.state.player.basic_info.gold, 1)
    assert.equal(first.unchanged(), true)
    assert.equal(first.projection().player.sbag_infos, base.player.sbag_infos)
    first.state.player.basic_info.detail_info.count = 4
    first.state.home.productionWork.settledAt.n = '2'
    first.state.combat.entities.enemy.hp = 8
    assert.equal(first.unchanged(), false)
    assert.deepEqual(base, before)
    const second = queryDraft(base, false, true)
    assert.equal(second.state.combat.entities.enemy.hp, 10)
    const published = first.projection()
    assert.equal(Object.getPrototypeOf(published.player.basic_info), Object.prototype)
    assert.equal(published.player.basic_info.detail_info.count, 4)
    first.state.player.basic_info.detail_info.count = 9
    assert.equal(published.player.basic_info.detail_info.count, 4)
    delete second.state.player.basic_info.gold
    second.state.player.basic_info.gold = 1
    assert.equal(second.unchanged(), false, 'reinsertion preserves JSON key order semantics')
})

test('local domains preserve arrays and replacements under ordinary mutation APIs', () => {
    const base = { player: { basic_info: { gold: 1 }, sbag_infos: { items: [{ itemnum: 3 }] } } }
    const draft = queryDraft(base, false, true)
    draft.state.player.sbag_infos.items[0].itemnum++
    assert.equal(base.player.sbag_infos.items[0].itemnum, 3)
    draft.state.player.basic_info = { gold: 7 }
    assert.equal(draft.projection().player.basic_info.gold, 7)
    assert.equal(readDraftField(draft.state, 'player').basic_info.gold, 7)
})

test('source checks borrow untouched nested domains and still detect retained mutations', () => {
    const tables = {},
        deadlines = new Map()
    const base = {
        player: { basic_info: { lv: 1 }, heros_info: { heros: [] }, sbag_infos: { items: [] } },
        achievements: { entries: {} },
        home: { level: 1, builds: [] },
    }
    acceptAchievementSources(base, tables, 10, deadlines)
    const draft = queryDraft(base, false, true)
    forkAchievementSources(base, draft.state, true)
    const finish = watchAchievementWrites(draft.state, base, draft.borrowed)
    try {
        const info = draft.state.player.basic_info
        checkAchievementWrites(draft.state)
        assert.equal(draft.projection().player.heros_info, base.player.heros_info)
        assert.equal(draft.projection().player.sbag_infos, base.player.sbag_infos)
        assert.equal(pendingAchievementSources(draft.state, tables, 11, deadlines, true).size, 0)
        info.lv = 2
        checkAchievementWrites(draft.state)
        assert(pendingAchievementSources(draft.state, tables, 11, deadlines, true).has('level'))
        assert.equal(base.player.basic_info.lv, 1)
        draft.state.player.heros_info.heros.push({ guid: '1' })
        checkAchievementWrites(draft.state)
        assert(pendingAchievementSources(draft.state, tables, 11, deadlines, true).has('hero-roster'))
        assert.equal(base.player.heros_info.heros.length, 0)
    } finally {
        finish()
    }
})
