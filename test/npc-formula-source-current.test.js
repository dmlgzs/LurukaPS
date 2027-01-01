import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { evaluateArenaFormula } from '../src/npc-kibo-formulas.js'

test('current serialized formula source evaluates newly configured health predicates with actual501 actor health', () => {
    const f = npc501Fixture('npc-formula-source-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        const state = f.state(),
            run = state.combat.npcDuel,
            self = Object.values(run.actors).find((actor) => actor.camp === 1 && run.in_fight[actor.uuid]),
            target = Object.values(run.actors).find((actor) => actor.camp === 2 && run.in_fight[actor.uuid])
        assert(self && target)
        const hp = (actor) => state.combat.entities[actor.uuid].hp,
            calls = []
        let threshold = hp(self) - 1
        const context = {
            parameter(index) {
                assert.equal(index, 25)
                return threshold
            },
            entity(item) {
                assert.equal(item.operation, -2)
                calls.push(item.target)
                assert([1, 2].includes(item.target))
                return hp(item.target === 1 ? self : target)
            },
        }
        // This exercises the pure arithmetic API using real run inputs. It is
        // not a damage/skill producer or a substitute actor-state resolver.
        assert.equal(evaluateArenaFormula(273, context), 1)
        threshold = hp(target) + 1
        assert.equal(evaluateArenaFormula(300, context), 10000)
        assert.deepEqual(calls, [1, 2])
        assert.throws(() => evaluateArenaFormula(1005), /invalid source stack/)
        const catalogue = JSON.parse(
                fs.readFileSync(new URL('../configs/npc-arena-formulas.json', import.meta.url), 'utf8'),
            ),
            table = fs.readFileSync(path.join(f.tables.dir, 'element_formula.json'))
        assert.equal(catalogue.origin, 'CURRENT_CLIENT_SERIALIZED_RPN')
        assert.equal(catalogue.table_sha256, createHash('sha256').update(table).digest('hex'))
        assert.equal(Object.keys(catalogue.formulas).length, 266 + catalogue.additions.ids.length)
        f.call('MultiCampaignQuit')
        assert.equal(f.state().multiCampaign, undefined)
    } finally {
        f.close()
    }
})
