import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { petDuelComprehension } from '../src/pet-duel-comprehension.js'

test('current6517 and11801 project arena aptitude tiers without mutating normal values or borrowing trial traits', () => {
    const f = npc501Fixture('duel-profile-current')
    try {
        f.prepare()
        f.call('GMCommands', { cmds: [{ command: Buffer.from('give 5 500134 1').toString('base64') }] })
        let ownedGuid
        f.store.transact(f.session.id, 0, (state) => {
            const owned = state.pets.find((p) => p.config_id === 500156),
                sameSpeciesAsTrial = state.pets.find((p) => p.config_id === 500134),
                tiers = new Map([
                    [1, 2],
                    [3, 4],
                    [5, 5],
                    [7, 6],
                    [229, 4],
                    [230, 3],
                ])
            ownedGuid = owned.guid
            owned.lv = 5
            owned.gene_infos = [] // Keep the base-aptitude fixture independent of factory DNA.
            for (const pet of [owned, sameSpeciesAsTrial])
                pet.comprehension = f.tables.get('pet_learningenum').map(({ attributeEnum: attr_id }) => {
                    const level = pet === owned ? tiers.get(attr_id) : 9,
                        row = f.tables.get('pet_talent_upgrade').find((r) => r.attrId === attr_id && r.level === level)
                    return { attr_id, level, init_level: level, value: row.InterA, cur_exp: 0 }
                })
        })
        const before = structuredClone(f.state().pets.find((p) => p.guid === ownedGuid)),
            login = f.coldLogin(),
            pets = f.decode(login, 'CSProtoPetInfoSync').flatMap((r) => r.pet_infos?.pets ?? []),
            sent = pets.find((p) => p.guid === ownedGuid)
        assert(sent)
        assert.deepEqual(sent.comprehension, before.comprehension)
        assert.deepEqual(Object.fromEntries(sent.kibo_comprehension.map((r) => [r.attr_id, r.value])), {
            1: 94,
            3: 102,
            5: 106,
            7: 625,
            229: 102,
            230: 98,
        })
        assert.equal(
            f.state().pets.find((p) => p.guid === ownedGuid).kibo_comprehension,
            undefined,
            'wire projection does not introduce a second persisted source of truth',
        )
        // Same-tier conversion is also present in official6517 line7524.
        const officialExample = {
            comprehension: [
                [1, 4],
                [5, 5],
                [3, 5],
                [7, 5],
                [230, 5],
                [229, 3],
            ].map(([attr_id, level]) => ({ attr_id, level })),
        }
        assert.deepEqual(
            petDuelComprehension(f.tables, officialExample).map((r) => r.value),
            [102, 106, 106, 500, 106, 98],
        )
        const stateBefore = structuredClone(f.state()),
            sqlBefore = f.sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11801).rsp) throw Error('arena-profile-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId }), /arena-profile-codec/)
            assert.deepEqual(f.state(), stateBefore)
            assert.deepEqual(f.sql(), sqlBefore)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId }),
            attr = f.decode(packets, 'SCProtoKiboDuelSingleInfoSync')[0].attr,
            row = attr.infos.find((p) => p.pet_guid.guid === ownedGuid),
            values = Object.fromEntries(row.attrs.attrs.map((a) => [a.attr_id, a.attr_val])),
            trial = attr.infos.find((p) => p.pet_conf_id === 500134),
            trialValues = Object.fromEntries(trial.attrs.attrs.map((a) => [a.attr_id, a.attr_val]))
        // Official11801 line226: same species/level and arena tiers. Other
        // personal DNA is intentionally outside this base-attribute fixture.
        assert.deepEqual([values[1], values[3], values[5]], ['1645300', '866445', '30276345'])
        assert.equal(trial.pet_lv, 30)
        assert.deepEqual([trialValues[1], trialValues[5]], ['6140160', '258939954'])
        assert.equal(values[6], '100', 'pre-init wire MAXSP is not native arena ultimate capacity')
        assert.equal(values[110], '2084', 'publish roster properties before the native SP reset')
        const actor = Object.values(f.state().combat.npcDuel.actors).find((a) => a.source_guid === ownedGuid)
        assert.equal(actor.base_properties[110].base, 0)
        assert.equal(actor.base_properties[226].base, 0)
        assert.equal(actor.base_properties[227].base, 0)
        assert.equal(actor.base_properties[105].base, 0)
        assert(
            actor.base_properties[6].base > 100,
            'runtime initialization separately installs the actual ultimate capacity',
        )
        assert.deepEqual(f.state().pets.find((p) => p.guid === ownedGuid).comprehension, before.comprehension)
    } finally {
        f.close()
    }
})
