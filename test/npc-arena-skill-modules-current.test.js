import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { geneStartupSkills } from '../src/pet-dna-skills.js'

test('11801 uses arena intrinsic slots plus owned numeric/effect gene modules while matching-species trials stay independent', () => {
    const f = npc501Fixture('duel-skill-modules-current')
    try {
        f.prepare()
        f.call('GMCommands', { cmds: [{ command: Buffer.from('give 5 500134 1').toString('base64') }] })
        let guid
        const genes = [
            { pos: 1, gene_id: 532040, gene_lv: 1 },
            { pos: 2, gene_id: 533067, gene_lv: 1 },
        ]
        f.store.transact(f.session.id, 0, (state) => {
            const owned = state.pets.find((p) => p.config_id === 500156),
                sameSpeciesAsTrial = state.pets.find((p) => p.config_id === 500134),
                tiers = new Map([
                    [1, 2],
                    [3, 4],
                    [5, 5],
                    [7, 6],
                    [229, 6],
                    [230, 3],
                ])
            guid = owned.guid
            owned.lv = 5
            owned.gene_infos = structuredClone(genes)
            sameSpeciesAsTrial.gene_infos = structuredClone(genes)
            sameSpeciesAsTrial.color = 1
            owned.comprehension = f.tables.get('pet_learningenum').map(({ attributeEnum: attr_id }) => {
                const level = tiers.get(attr_id),
                    row = f.tables.get('pet_talent_upgrade').find((r) => r.attrId === attr_id && r.level === level)
                return { attr_id, level, init_level: level, cur_exp: 0, value: row.InterA }
            })
        })
        const original = structuredClone(f.state().pets),
            packets = f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId }),
            attr = f.decode(packets, 'SCProtoKiboDuelSingleInfoSync')[0].attr,
            owned = attr.infos.find((p) => p.pet_guid.guid === guid),
            intrinsic = owned.skills.find((m) => m.module_type === 4).sub_modules[0].skills.skills,
            learned = owned.skills.find((m) => m.module_type === 5).sub_modules[0].skills.skills,
            trial = attr.infos.find((p) => p.pet_conf_id === 500134),
            values = Object.fromEntries(owned.attrs.attrs.map((a) => [a.attr_id, a.attr_val]))
        assert.deepEqual(
            geneStartupSkills(
                f.tables,
                original.find((p) => p.guid === guid),
            ).map((s) => s.skill_id),
            [532040],
            'active-effect view does not register flat attribute IDs as extra passive effects',
        )
        // Current official11801, config500156: no other-mode501..604 slots.
        assert.deepEqual(
            intrinsic.map((s) => [s.skill_id, s.skill_slot, s.type ?? 0]),
            [
                [5010012, 1, 0],
                [5010013, 2, 0],
                [50015605, 206, 0],
                [51020158, 351, 1],
            ],
        )
        assert.deepEqual(
            learned.map((s) => [s.skill_id, s.skill_slot ?? 0, s.type ?? 0]),
            [
                [532040, 0, 0],
                [533067, 0, 0],
            ],
        )
        assert.deepEqual(
            [values[1], values[3], values[5], values[7], values[229], values[230]],
            ['1645300', '866445', '30276345', '3625', '1610764', '1568000'],
        )
        assert.equal(trial.pet_color ?? 0, 0)
        assert(!trial.skills.some((m) => m.module_type === 5), 'owned DNA cannot be borrowed by a configured trial')
        assert.deepEqual(trial.gene_list, [])
        assert.deepEqual(owned.gene_list, [])
        const actor = Object.values(f.state().combat.npcDuel.actors).find((a) => a.source_guid === guid)
        assert.equal(actor.skill_levels[532040], 1)
        assert.equal(actor.skill_levels[533067], 1)
        assert.equal(actor.skill_levels[50004505], undefined, 'unissued other-mode skills do not become arena origins')
        assert.deepEqual(f.state().pets, original, 'arena projections do not edit permanent pets')
    } finally {
        f.close()
    }
})
