import test from 'node:test'
import assert from 'node:assert/strict'
import { queryDraft } from '../src/query-draft.js'
import { watchAchievementWrites, checkAchievementWrites } from '../src/achievement-write-sources.js'
import { acceptAchievementSources, forkAchievementSources, pendingAchievementSources } from '../src/dirty-rows.js'

test('domain source checks leave unrelated player branches borrowed while retained edits are observed', () => {
    const tables = {},
        deadlines = new Map()
    const base = {
        player: { basic_info: { lv: 1 }, heros_info: { heros: [] }, sbag_infos: { items: [] } },
        achievements: { entries: {} },
    }
    acceptAchievementSources(base, tables, 10, deadlines)
    const draft = queryDraft(base, false, true)
    forkAchievementSources(base, draft.state, true)
    const finish = watchAchievementWrites(draft.state, base, draft.borrowed)
    try {
        const info = draft.state.player.basic_info
        checkAchievementWrites(draft.state)
        assert(Object.getOwnPropertyDescriptor(draft.state.player, 'heros_info').get)
        assert(Object.getOwnPropertyDescriptor(draft.state.player, 'sbag_infos').get)
        assert.equal(pendingAchievementSources(draft.state, tables, 11, deadlines, true).size, 0)
        info.lv = 2
        checkAchievementWrites(draft.state)
        assert(pendingAchievementSources(draft.state, tables, 11, deadlines, true).has('level'))
        assert.equal(base.player.basic_info.lv, 1)
        draft.state.player = {
            basic_info: { lv: 2 },
            heros_info: { heros: [{ guid: '1' }] },
            sbag_infos: { items: [] },
        }
        checkAchievementWrites(draft.state)
        assert(pendingAchievementSources(draft.state, tables, 11, deadlines, true).has('hero-roster'))
    } finally {
        finish()
    }
})
