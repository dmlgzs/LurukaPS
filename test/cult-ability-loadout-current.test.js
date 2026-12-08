import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { effectiveGrowupSkills } from '../src/growup-skills.js'
import { cultArchiveLoadout } from '../src/cult-archive-trial.js'

test('current ability conditions latch and normal examination issues the official 60-level tier at magic248', () => {
    const f = permanentFixture('cult-ability-loadout')
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(1, 90)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.growup_train_attr.find((a) => a.attr_id === 101).attr_value = 248
        })
        const before = f.state(),
            owned = structuredClone(before.player.heros_info)
        const packets = f.call('GetTrialGroup', { u32: 60001 })
        const preview = f.state().cultTrialPreparation
        assert(preview, 'the actual5989 handler must succeed')
        assert.deepEqual(
            preview.heroes.map((h) => h.hero_lv),
            [60, 60, 60],
        )
        assert.deepEqual(
            preview.pets.map((p) => p.customized_id),
            [307, 308, 309],
        )
        const wire = f.decode(packets, 'CSProtoTrialDatas')
        assert.deepEqual(
            wire.trial_heros.map((h) => h.hero_lv),
            [60, 60, 60],
        )
        assert.deepEqual(f.state().player.heros_info, owned)
        assert(f.g().skill_tree_data.unlocked_nodes.includes(102))
        const group = f.state().player.group_mgrs.find((m) => m.type === 8)
        f.store.transact(f.session.id, 0, (s) => {
            // Old previews have no tier fingerprint. Preserve their edited
            // ordering/control while upgrading from the authored templates.
            delete s.cultTrialPreparation.loadout_fingerprint
            const g = s.player.group_mgrs.find((m) => m.type === 8).groups[0]
            g.heros.reverse()
            g.control = g.heros[0].hero_id
        })
        f.call('GetTrialGroup', { u32: 60001 })
        const refreshed = f.state().player.group_mgrs.find((m) => m.type === 8).groups[0]
        assert.deepEqual(refreshed.heros, [...group.groups[0].heros].reverse())
        assert.equal(refreshed.control, refreshed.heros[0].hero_id)
        const accepted = f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        assert(accepted.some((p) => p.id === 9610))
        assert.deepEqual(
            f.state().cultTrial.heroes.map((h) => h.hero_lv),
            [60, 60, 60],
        )
        assert.equal(f.state().cultTrialPreparation, undefined)
        const entry = f.state().activities[60001]
        entry.growup.growup_train_attr.forEach((a) => {
            a.attr_value = 0
        })
        const latched = effectiveGrowupSkills(f.system, entry.growup, 60001)
        assert(latched.tree.unlocked_nodes.includes(102), 'attribute loss does not revoke an unlocked ability')
        const config = f.system.config(60001)
        const saved = {
            growup_train_attr: [{ attr_id: 101, attr_value: 600 }],
            skill_tree_data: { chains: [], unlocked_nodes: [] },
        }
        assert.equal(
            cultArchiveLoadout(f.game.activities, { activity_id: 60001, archive_id: 1, archive: saved }, config)
                .herointerimid,
            '30009|30010|30011',
        )
        assert.equal(before.world.map_id, 101001)
    } finally {
        f.store.close()
    }
})
