import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { createPets } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import { syncLinkPower } from '../src/currency.js'
import { ErrorCode } from '../src/error-codes.js'
import { petSkillSlotBindings } from '../src/battle.js'
import { geneStartupSkills } from '../src/pet-dna-skills.js'
import { combatState } from '../src/combat-state.js'
import { recordPetCooldown } from '../src/hero-cooldowns.js'

test('opt-in 6523 applies the cooldown term once on an equipped pet and removes it on replacement', () => {
    const f = petModelFixture('pet-cd-experiment', ':memory:', { cooldownFruit: true })
    const { tables, protocol } = f
    try {
        const guid = f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 50
            syncLinkPower(tables, s)
            const [pet] = createPets(tables, s, 500072, 1, 1001, () => 0)
            const hero = s.player.heros_info.heros[0]
            const manager = s.player.group_mgrs.find((g) => g.type === 1)
            const group = manager.groups.find((g) => g.id === manager.cur_group)
            group.control = hero.guid
            hero.pet_id = pet.guid
            group.heros[0] = { hero_id: hero.guid, pet_id: pet.guid }
            Object.assign(pet, {
                hero_id: hero.guid,
                lv: 50,
                favor_lv: 10,
                favor_val: 0,
                gene_infos: [532049, 533008, 533076, 533029, 533079, 533062, 533014].map((gene_id, i) => ({
                    pos: i + 1,
                    gene_id,
                    gene_lv: 1,
                })),
            })
            grantRewards(
                tables,
                s,
                [1750014, 1750048, 1750082, 1750038].map((itemid) => ({ itemtype: 3, itemid, itemnum: 1 })),
            )
            return pet.guid
        })
        const pet = () => f.state().pets.find((p) => p.guid === guid)
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.store.transact(f.session.id, 0, (state) => {
            const now = f.game.clock()
            const combat = combatState(state, now)
            combat.petSp = { [guid]: 17 }
            assert(
                recordPetCooldown(
                    { tables, state, now },
                    state.pets.find((p) => p.guid === guid),
                    {
                        skill: {
                            skill_id: 50007201,
                            slot: 206,
                            begin_time: String(now * 1000),
                            cd_time_p: String(now * 1000 + 18000),
                            segment: 0,
                        },
                    },
                ),
            )
        })
        const previous = structuredClone(f.state().combat.heroCooldowns.actors[guid])
        const decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
        const inspect = (packets, amount) => {
            const actors = packets
                .filter((p) => p.id === 10006)
                .flatMap((p) => decode(p).heros)
                .filter((a) => a.hero_guid === guid)
            const modules = actors.flatMap((a) => a.modules.filter((m) => m.module_type === 5))
            assert(modules.length)
            for (const mod of modules) {
                const sub = mod.sub_modules[0]
                assert.deepEqual(
                    sub.attrs.attrs.filter((a) => a.attr_id === 115).map((a) => Number(a.attr_val)),
                    amount ? [amount] : [],
                )
                assert(!sub.skills.skills.some((s) => [533040, 533041, 533042].includes(s.skill_id)))
                assert(sub.skills.skills.some((s) => s.skill_id === 532049))
            }
        }
        const feed = (item_id, slot_pos) => f.call('UseGeneFruitReq', { pet_id: guid, item_id, slot_pos })
        const original = f.state()
        const packet = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 6523) throw Error('experiment reply failed')
                return packet.call(this, name, data, ...args)
            }
            assert.throws(() => feed(1750014, 0), /experiment reply failed/)
        } finally {
            f.game.packet = packet
        }
        assert.deepEqual(f.state(), original)
        for (const [item, id, amount, slot] of [
            [1750014, 533040, 840, 0],
            [1750048, 533041, 1260, 8],
            [1750082, 533042, 1680, 8],
            [1750038, 533011, 0, 8],
        ]) {
            const frames = feed(item, slot)
            const ack = frames.findIndex((p) => p.id === 6523)
            assert(ack > 0)
            inspect(frames.slice(0, ack), amount)
            const profile = frames
                .slice(0, ack)
                .filter((p) => p.id === 6517)
                .flatMap((p) => decode(p).pet_infos.pets)
                .find((p) => p.guid === guid)
            assert.equal(profile.gene_infos.find((g) => g.pos === 8).gene_id, id)
            assert(!frames.some((p) => p.id === 10800))
            assert.deepEqual(f.state().combat.heroCooldowns.actors[guid], previous)
            assert.equal(f.state().combat.petSp[guid], 17)
            assert(!f.state().player.sbag_infos.items.some((i) => i.itemid === item && i.itemnum))
            if (amount) {
                assert(!petSkillSlotBindings(tables, f.state(), pet()).has(id))
                assert(
                    geneStartupSkills(tables, pet()).some((s) => s.skill_id === id),
                    'native catalogue remains unchanged',
                )
            }
            if (id === 533040) {
                const saved = f.state()
                assert.throws(
                    () => feed(1750048, 1),
                    (e) => e.code === ErrorCode.PetCongenitalSkillNotChange,
                )
                assert.deepEqual(f.state(), saved)
            }
            if (id === 533042) inspect(f.call('EnterGame', { open_id: f.name }, {}), amount)
        }
    } finally {
        f.store.close()
    }
})
