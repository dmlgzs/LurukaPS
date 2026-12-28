import test from 'node:test'
import assert from 'node:assert/strict'
import { advanceArenaScores, arenaScoreClockStart, markArenaScoreMembership } from '../src/npc-kibo-score.js'
import { shiftArenaSimulationClocks } from '../src/npc-kibo-simulation-clocks.js'

function fixture() {
    const packets = []
    const c = {
        now: 100,
        tables: { get: () => [{ title: 'KIBO_DUEL_ARENA_MODE_SCORE_VELOCITY', value: '0#25|60#50|150#75' }] },
        state: {
            combat: {
                npcDuel: {
                    actors: { self: { camp: 1 }, enemy: { camp: 2 } },
                    in_fight: { self: {}, enemy: {} },
                    scores: { 1: 1000, 2: 1000 },
                    regular_started_at: 100,
                    end_at: 280,
                    ...arenaScoreClockStart(100),
                },
            },
        },
        push: (name, value) => packets.push({ name, value }),
    }
    return {
        c,
        packets,
        run: () => c.state.combat.npcDuel,
        at: (ms) => {
            c.now = ms / 1000
            return advanceArenaScores(c)
        },
    }
}

test('E1 keeps a120ms phase, grants empty grace, quantizes late actual deltas and resets grace on refill', () => {
    const f = fixture(),
        { c } = f
    delete f.run().in_fight.enemy
    markArenaScoreMembership(c)
    for (let ms = 100120; ms <= 100960; ms += 120) assert.equal(f.at(ms), false)
    assert.equal(f.run().scores[2], 1000)
    assert(f.at(101080))
    assert.equal(f.run().scores[2], 998)
    assert(f.at(101200))
    assert.equal(f.run().scores[2], 996)
    assert(f.at(101440))
    assert.equal(f.run().scores[2], 991, 'a delayed240ms delta loses5, not two E2 steps of2')
    assert.equal(f.run().score_next_at, 101.56)
    f.run().in_fight.enemy = {}
    markArenaScoreMembership(c)
    assert.equal(f.run().score_empty_since, undefined)
    c.now = 101.5
    delete f.run().in_fight.enemy
    markArenaScoreMembership(c)
    f.at(102400)
    assert.equal(f.run().scores[2], 991)
    assert(f.at(102520))
    assert.equal(f.run().scores[2], 989)
    c.state.combat.npcDuel = { ...f.run(), ...shiftArenaSimulationClocks(f.run(), 3000) }
    assert.equal(f.at(105600), false, 'pause translates the pending score phase without losing more points')
    assert(f.at(105640))
    assert.equal(f.run().scores[2], 987)
    delete f.run().in_fight.self
    markArenaScoreMembership(c)
    f.at(107000)
    assert.equal(f.run().scores[2], 987, 'both empty does not lose score')
    assert(f.packets.every((p) => p.name === 'SCProtoKiboDuelArenaScoreInfoSync'))
})

test('E1 migrates continuous fractions without retrocharge and uses table rate boundaries with discrete zero time', () => {
    const f = fixture(),
        { c } = f
    delete f.run().score_model
    f.run().score_remainders = { 2: 999 }
    delete f.run().in_fight.enemy
    f.at(150000)
    assert.equal(f.run().scores[2], 1000)
    assert.equal(f.run().score_legacy.remainders[2], 999)
    assert.equal(f.run().score_remainders, undefined)
    assert.equal(f.at(151120), true)
    assert.equal(f.run().scores[2], 998, 'a delayed first tick does not charge the one-second grace')
    Object.assign(f.run(), { score_at: 160.88, score_next_at: 161, score_empty_since: 150, scores: { 1: 1000, 2: 20 } })
    f.at(161120)
    assert.equal(f.run().scores[2], 13, 'LOCAL split uses25 through whole second60 and50 from61')
    f.run().scores = { 1: 1000, 2: 1 }
    f.at(161240)
    assert.equal(f.run().scores[2], 0)
    assert.equal(
        f.run().scoreOutcome.atMs,
        161240,
        'zero belongs to the discrete execution, not a backsolved continuous instant',
    )
    assert.equal(f.run().scoreOutcome.source, 'passive')
})
