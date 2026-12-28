import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { achievementCatalogue, observeAchievements } from '../src/achievements.js'
import { watchAchievementWrites } from '../src/achievement-write-sources.js'
import {
    acceptAchievementSources,
    forkAchievementSources,
    observeRows,
    onlyObserved,
    pendingAchievementSources,
    publishRows,
    recordObservedLedger,
    writableRows,
} from '../src/dirty-rows.js'
import { freezeData } from '../src/plain-data.js'
import { Tables, seedPlayer } from '../src/player.js'
import { queryDraft } from '../src/query-draft.js'

const tables = new Tables(path.resolve(import.meta.dirname, '../../Tables/Tables')),
    now = 1797359061
// A committed save whose achievements have all been observed once.
function committed() {
    const state = seedPlayer(tables, 1001, 'observed-ledger')
    observeAchievements(tables, state, now)
    freezeData(state.achievements.entries)
    publishRows(state.achievements.entries)
    acceptAchievementSources(state, tables, now, new Map())
    return state
}
function request(base, handle) {
    const draft = queryDraft(base, false, true),
        { state } = draft
    forkAchievementSources(base, state, true)
    const finish = watchAchievementWrites(state, base, draft.borrowed, tables)
    handle(state)
    // notifyAchievements() accepts its result before the request ends.
    acceptAchievementSources(state, tables, now, new Map())
    finish()
    return pendingAchievementSources(state, tables, now, new Map(), true)
}
const observe = (state, selection) =>
    observeRows(state, 'achievements', 'entries', () => observeAchievements(tables, state, now, selection))
const levelUp = (state) => {
    state.player.basic_info.lv += 10
    const changed = observe(state)
    assert(changed.length > 0, 'the fixture must produce progress')
    return changed
}

test('progress written by the observer does not request a full recalculation', () => {
    const dirty = request(committed(), levelUp)
    assert(dirty && !dirty.has('*'))
})

test('claims and foreign ledger edits still request a full recalculation', () => {
    const edits = {
        claim(state) {
            Object.values(state.achievements.entries)[0].claimed = true
        },
        'claim after own progress'(state) {
            const [id] = levelUp(state),
                rows = writableRows(state.achievements, 'entries')
            rows[id] = { ...rows[id], claimed: true }
        },
        'edit before own progress'(state) {
            const entries = { ...state.achievements.entries }
            delete entries[Object.keys(entries)[0]]
            state.achievements = { ...state.achievements, entries: Object.freeze(entries) }
            state.player.basic_info.lv += 10
            observe(state)
        },
        'award point'(state) {
            levelUp(state)
            state.achievements.lastAwardPoint += 1
        },
        reset(state) {
            state.achievements = { entries: {}, lastAwardPoint: 0 }
        },
    }
    for (const [name, edit] of Object.entries(edits)) {
        const dirty = request(committed(), edit)
        assert(dirty?.has('*'), name)
    }
})

test('ledger ancestry is directional, bounded and requires sealed rows', () => {
    const rows = (n) => Object.freeze({ 1: { value: n } }),
        ledger = (entries) => ({ entries, lastAwardPoint: 0 }),
        chain = [rows(0)]
    for (let i = 1; i <= 80; i++) {
        chain.push(rows(i))
        recordObservedLedger(chain[i - 1], chain[i])
    }
    assert.equal(onlyObserved(ledger(chain[0]), ledger(chain[3])), true)
    assert.equal(onlyObserved(ledger(chain[3]), ledger(chain[0])), false)
    assert.equal(onlyObserved(ledger(chain[0]), ledger(rows(3))), false)
    assert.equal(onlyObserved(ledger(chain[0]), ledger(chain[80])), false, 'a long chain falls back')
    assert.equal(onlyObserved(undefined, ledger(chain[1])), false)
    const open = { 1: { value: 1 } }
    recordObservedLedger(chain[0], open)
    assert.equal(onlyObserved(ledger(chain[0]), ledger(open)), false)
})

test('a partial observation finds what a full one finds', () => {
    const base = committed(),
        model = achievementCatalogue(tables),
        full = structuredClone(base),
        partial = structuredClone(base)
    full.player.basic_info.lv += 10
    partial.player.basic_info.lv += 10
    const all = observeAchievements(tables, full, now),
        dirty = request(base, (state) => void (state.player.basic_info.lv += 10)),
        selected = new Set([...dirty].flatMap((source) => [...(model.bySource.get(source) ?? [])]))
    assert(!dirty.has('*') && selected.size < model.rows.length)
    assert.deepEqual(observeAchievements(tables, partial, now, selected), all)
})
