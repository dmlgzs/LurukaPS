import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { arenaDamageElement, arenaElementParameter } from '../src/npc-kibo-damage-inputs.js'

test('current damage source resolves new inputs and refuses the newly conflicting alias after actual501 setup', () => {
    const f = npc501Fixture('npc-damage-source-current', { layoutVersion: 5 })
    try {
        assert.equal(f.store.layoutVersion, 5)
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
        const latest = arenaDamageElement(480141037)
        assert(latest, 'current damage480141037 must be available')
        assert.deepEqual(latest.tags, [22, 35, 303])
        assert.equal(latest.formula_id, 2)
        assert.equal(latest.recoverSP, 1400)
        assert.equal(arenaElementParameter(f.tables, 480141037, 0, 1, 0), 5000)
        assert.deepEqual(arenaDamageElement(480141008).tags, [22, 35, 302])
        assert.deepEqual(arenaDamageElement(480141018).tags, [22, 35, 303])
        assert.equal(arenaDamageElement(500399003), null)
        assert.throws(() => arenaElementParameter(f.tables, 500399003, 0, 1, 0), /Ambiguous/)
        const catalogue = JSON.parse(fs.readFileSync(new URL('../configs/npc-arena-damage.json', import.meta.url)))
        assert.equal(catalogue.origin, 'CURRENT_CLIENT_STATIC')
        assert.equal(catalogue.root_assets, 8009)
        const ordinary = JSON.parse(fs.readFileSync(new URL('../configs/current-break-catalog.json', import.meta.url))),
            sources = JSON.parse(fs.readFileSync(path.join(f.tables.dir, '../decoded-sources.json')))
        for (const role of ['azurconfig', 'vstring']) {
            const source = sources.find((row) => row.role === role)
            assert.equal(catalogue.sources[role].sha256, source.decodedSha256)
            assert.equal(ordinary.sources[role].sha256, source.decodedSha256)
        }
        for (const id of [480141008, 480141018, 480141037])
            assert.deepEqual(ordinary.elements[id].config.types, arenaDamageElement(id).tags)
        assert.equal(ordinary.elements[480141037].config.weakBreakDamageRate, 361)
        f.call('MultiCampaignQuit')
        assert.equal(f.state().multiCampaign, undefined)
    } finally {
        f.close()
    }
})
