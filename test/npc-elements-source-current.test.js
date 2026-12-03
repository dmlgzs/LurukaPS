import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { arenaElementMetadata, arenaConfiguredInjections } from '../src/npc-kibo-elements.js'

test('element relationship catalogue uses actual current sources and changed bindings while real501 enters and exits with no legacy fallback', () => {
    const f = npc501Fixture('npc-elements-source-current')
    try {
        const catalogue = JSON.parse(
                fs.readFileSync(new URL('../configs/npc-arena-elements.json', import.meta.url), 'utf8'),
            ),
            sources = JSON.parse(fs.readFileSync(path.join(f.tables.dir, '../decoded-sources.json'), 'utf8'))
        assert.equal(catalogue.origin, 'CURRENT_CLIENT_STATIC')
        for (const role of ['azurconfig', 'vstring']) {
            const source = sources.find((row) => row.role === role)
            assert(source)
            assert.equal(catalogue[role + '_sha256'], source.decodedSha256)
        }
        // Actual current roots already bound by the current hero-grade table;
        // lookups must not substitute the older all-family catalogue.
        assert.equal(arenaElementMetadata(109001394).status, 'resolved')
        assert.equal(arenaElementMetadata(109001394).type, 'ConfigTBuffElementParams')
        assert.equal(arenaElementMetadata(112001302).status, 'resolved')
        const relation = arenaConfiguredInjections(600030, 600083)
        assert.equal(relation.status, 'configured')
        assert.equal(relation.paths[0].policy, 'parent-after-parse')
        // Data migration does not relax resource ambiguity or ownership.
        assert.equal(arenaElementMetadata(108001162).status, 'ambiguous')
        assert.equal(arenaElementMetadata(999999999).status, 'unavailable')
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        assert.equal(f.state().multiCampaign.duel_id, f.duel.id)
        assert(f.state().combat.npcDuel)
        f.call('MultiCampaignQuit')
        assert.equal(f.state().multiCampaign, undefined)
        assert.equal(f.state().combat?.npcDuel, undefined)
    } finally {
        f.close()
    }
})
