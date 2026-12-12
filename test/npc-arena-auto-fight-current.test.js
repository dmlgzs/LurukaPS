import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('11871 uses current area unlock and leaves card deployment to the client trainer graph', () => {
    const f = npcArenaFixture('auto-fight-contract-current', 1003)
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        const [condition, area, level] = f.duel.autoCondition.split('|').map(Number)
        assert.equal(condition, 12100)
        assert.equal(f.tables.find('common_condition', condition).name, 'KiboDuelAreaLevel')
        const before = structuredClone(f.state())
        assert.throws(() => f.call('KiboDuelArenaAutoFightSync', { status: 1 }), /automatic battle is locked/)
        assert.deepEqual(f.state(), before, 'rejected enable does not modify the arena or unlock progress')
        f.store.transact(f.session.id, 0, (state) => {
            state.kiboDuelAreas ??= {}
            state.kiboDuelAreas[area] = { ...state.kiboDuelAreas[area], lvl: level }
        })
        const initial = structuredClone(f.state().combat.npcDuel)
        const packets = f.call('KiboDuelArenaAutoFightSync', { status: 1 })
        assert.equal(f.state().combat.npcDuel.auto_fight, true)
        assert.deepEqual(f.state().combat.npcDuel, { ...initial, auto_fight: true })
        assert.equal(f.decode(packets, 'SCProtoKiboInFightChange').length, 0)
        assert.equal(f.decode(packets, 'SCProtoKiboDuelPlaySummonActionStart').length, 0)
        assert.equal(f.decode(packets, 'SCProtoSummonTimelinePlaySync').length, 0)
        f.call('KiboDuelArenaAutoFightSync', { status: 1 })
        assert.deepEqual(f.state().combat.npcDuel, { ...initial, auto_fight: true })
        f.call('KiboDuelArenaAutoFightSync', { status: 2 })
        assert.deepEqual(f.state().combat.npcDuel, { ...initial, auto_fight: false })
    } finally {
        f.close()
    }
})
