import test from 'node:test'
import assert from 'node:assert/strict'
import { arenaPetAttributes } from '../src/kibo-arena-attributes.js'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('current11801 includes owned cumulative star-soul extras once without multiplying them by arena aptitude or borrowing trial sources', () => {
    const f = npc501Fixture('duel-star-soul-current')
    try {
        f.prepare()
        let guid, baseline, source
        f.store.transact(f.session.id, 0, (state) => {
            const pet = state.pets.find((p) => p.config_id === 500156)
            guid = pet.guid
            pet.lv = 5
            pet.gene_infos = []
            pet.soul_link_level = '4294967297'
            baseline = arenaPetAttributes(f.tables, pet.config_id, pet.lv, pet)
            const template = f.tables.find('pet', pet.config_id).starsoulId
            source = f.tables
                .get('pet_starsoul')
                .find((r) => r.templateId === template && r.group === 1 && r.node === 2)
            assert(source && source.attrSumParam)
            pet.soul_link_level = '4294967298'
        })
        const before = structuredClone(f.state().pets.find((p) => p.guid === guid)),
            packets = f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId }),
            infos = f.decode(packets, 'SCProtoKiboDuelSingleInfoSync')[0].attr.infos,
            info = infos.find((p) => p.pet_guid.guid === guid),
            old = new Map(baseline.attrs.attrs.map((a) => [a.attr_id, BigInt(a.attr_val)])),
            values = new Map(info.attrs.attrs.map((a) => [a.attr_id, BigInt(a.attr_val)]))
        for (const token of source.attrSumParam.split('|')) {
            const [id, value] = token.split('#').map(Number)
            assert.equal(values.get(id) - (old.get(id) ?? 0n), BigInt(value))
        }
        assert.equal(
            values.get(5),
            old.get(5),
            'cumulative extra HP does not rewrite or aptitude-scale external base HP',
        )
        const actor = Object.values(f.state().combat.npcDuel.actors).find((a) => a.source_guid === guid),
            hpExtra = Number(
                source.attrSumParam
                    .split('|')
                    .find((t) => t.startsWith('2005#'))
                    .split('#')[1],
            )
        assert.equal(actor.max_hp, baseline.hp + hpExtra)
        for (const trial of infos.filter((p) => p.pet_guid.is_trial)) {
            const neutral = arenaPetAttributes(f.tables, trial.pet_conf_id, trial.pet_lv)
            assert.deepEqual(trial.attrs, neutral.attrs)
        }
        assert.deepEqual(
            f.state().pets.find((p) => p.guid === guid),
            before,
        )
    } finally {
        f.close()
    }
})
