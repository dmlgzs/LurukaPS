import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { OpeningSettings } from '../src/opening-settings.js'
import { playerCardSnapshot } from '../src/player-card-items.js'
import { playerTitleSnapshot } from '../src/player-titles.js'
import { parseRewards } from '../src/rewards.js'

function harness(t) {
    const f = petModelFixture('login-gift')
    t.after(() => f.store.close())
    f.ready = () => f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
    f.tick = () => (f.game.tick(f.session.id, f.session) ?? []).filter((p) => p.id === 5104)
    return f
}

test('a tie-in activity gives its shown reward once while it is open', (t) => {
    const f = harness(t),
        row = f.tables.get('game_events').find((event) => event.type === 140)
    if (!row) {
        f.ready()
        f.tick()
        assert.equal(f.state().activityLoginGifts, undefined)
        return
    }
    const openings = new OpeningSettings(f.store.db, f.tables),
        setting = { enabled: false, starts_at: 0, ends_at: 0, revision: 1 },
        rewards = parseRewards(row.rewardShow)
    const owned = () => {
        const cards = playerCardSnapshot(f.tables, f.state()).bags.map((item) => item.config),
            titles = Object.values(playerTitleSnapshot(f.tables, f.state())).flat()
        return rewards.filter(({ itemtype, itemid }) => (itemtype === 26 ? cards : titles).includes(itemid)).length
    }
    f.ready()
    openings.save('activity', row.id, setting)
    f.tick()
    assert.equal(owned(), 0)
    openings.save('activity', row.id, null)
    assert.equal(f.tick().length, 1)
    assert.equal(owned(), rewards.length)
    assert.deepEqual(f.state().activityLoginGifts, [row.id])
    assert.equal(f.tick().length, 0)
})
