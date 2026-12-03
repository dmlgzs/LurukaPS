import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { arenaDamageElement, arenaElementParameter } from '../src/npc-kibo-damage-inputs.js'

test('current damage source resolves new inputs and refuses the newly conflicting alias after actual501 setup', () => {
    const f = npc501Fixture('npc-damage-source-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        // Catalogue/parameter queries in a real accepted run are component
        // checks, not evidence that its actor owns or cast this sample skill.
        const added = arenaDamageElement(500043008)
        assert(added, 'current damage500043008 must be available')
        assert.equal(added.formula_id, 2)
        assert.deepEqual(added.tags, [32, 310, 22])
        assert.equal(arenaElementParameter(f.tables, 500043008, 0, 1, 0), 3500)
        assert.equal(arenaDamageElement(101003017).recoverSP, 3899)
        assert.equal(arenaDamageElement(500399003), null)
        assert.throws(() => arenaElementParameter(f.tables, 500399003, 0, 1, 0), /Ambiguous/)
        const catalogue = JSON.parse(fs.readFileSync(new URL('../configs/npc-arena-damage.json', import.meta.url)))
        assert.equal(catalogue.origin, 'CURRENT_CLIENT_STATIC')
        assert.equal(catalogue.root_assets, 8008)
        f.call('MultiCampaignQuit')
        assert.equal(f.state().multiCampaign, undefined)
    } finally {
        f.close()
    }
})
