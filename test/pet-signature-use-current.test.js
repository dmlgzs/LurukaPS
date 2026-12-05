import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { handbookPlan } from '../src/pet-handbook.js'
import { achievementCatalogue } from '../src/achievements.js'
import { parseRewards } from '../src/rewards.js'

test('current pet signature use continues beyond handbook caps and imports only its qualified old lower bound once', () => {
    const f = petModelFixture('pet-signature-use-current'),
        state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        sequences = () => f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all()
    const bind = (s, guid) => {
        const manager = activeFormationManager(s),
            group = manager.groups.find((g) => g.id === manager.cur_group),
            hero = s.player.heros_info.heros.find((h) => h.guid === group.control),
            pet = s.pets.find((p) => p.guid === guid)
        // Independent valid post-binding checkpoint; this tests casts, not a
        // full tutorial or formation binding protocol replay.
        pet.hero_id = hero.guid
        hero.pet_id = pet.guid
        group.heros.find((h) => h.hero_id === hero.guid).pet_id = pet.guid
    }
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const pet = f.owned(500001),
            cap = handbookPlan(f.tables, pet.config_id).maxCasts,
            signature = pet.inherent_skills.find((s) => s.skill_slot === 206).skill_id
        assert.equal(cap, 50)
        f.store.transact(f.session.id, 0, (s) => {
            bind(s, pet.guid)
            s.petHandbookCasts = { ...(s.petHandbookCasts ?? {}), [pet.config_id]: cap }
            delete s.petSignatureUseProgress // trusted pre-upgrade state, not earned casts
        })
        f.call('EnterGame', { open_id: f.name }, {})
        const migrated = structuredClone(state().petSignatureUseProgress)
        f.store.transact(f.session.id, 0, (s) => {
            bind(s, pet.guid)
            s.petSignatureUseProgress = { ...(s.petSignatureUseProgress ?? {}), version: 1, counts: { 206: '99' } }
            s.achievements.entries[5030022] = { value: 1000, finishTime: 1799999000, claimed: true }
            s.achievements.entries[5030023] = { value: 9999, finishTime: 0, claimed: false }
        })
        const request = (index, skill = signature) => ({
                unit_id: pet.guid,
                skill: { skill_id: skill },
                op_time: '1800000000000',
                verify_info: {
                    battle_index: String((BigInt(f.session.id) << 32n) | BigInt(index)),
                    related_index: '0',
                    op_time: '1800000000000',
                    source_type: 0,
                    source_id: '0',
                },
            }),
            first = request(1),
            before = state(),
            disk = sql(),
            seq = sequences(),
            encode = f.protocol.encode,
            type = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (t, data) {
                if (t === type && data.achievements.some((a) => a.id === 5030021 && a.count[0] === 100))
                    throw Error('pet-signature-count-codec')
                return encode.call(this, t, data)
            }
            assert.throws(() => f.call('SkillStart', first), /pet-signature-count-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.deepEqual(sequences(), seq)
        const packets = f.call('SkillStart', first),
            row = decode(packets.find((p) => p.id === 9900)).achievements.find((a) => a.id === 5030021)
        assert.deepEqual(row.count, [100])
        assert(BigInt(row.finish_time) > 0n)
        assert.equal(migrated.counts[206], String(cap), 'real login seals the recorded legacy lower bound')
        assert.equal(state().petSignatureUseProgress.counts[206], '100')
        assert.equal(state().petHandbookCasts[pet.config_id], cap, 'the old handbook cap does not cap lifetime uses')
        f.call('SkillStart', first)
        f.call('SkillStop', {
            unit_id: pet.guid,
            skill_id: String(signature),
            op_time: first.op_time,
            verify_info: { ...first.verify_info, related_index: first.verify_info.battle_index },
        })
        f.call('SkillStart', first)
        assert.equal(state().petSignatureUseProgress.counts[206], '100')
        f.call('SkillStart', request(2))
        assert.equal(state().petSignatureUseProgress.counts[206], '101')
        assert.equal(state().petHandbookCasts[pet.config_id], cap)
        const other = pet.inherent_skills.find((s) => s.skill_slot !== 206)
        assert(other)
        f.call('SkillStart', request(3, other.skill_id))
        assert.equal(
            state().petSignatureUseProgress.counts[206],
            '101',
            'a passive/other pet skill is not its signature',
        )
        assert(state().achievements.entries[5030022].claimed)
        assert.equal(state().achievements.entries[5030023].value, 101)
        const model = achievementCatalogue(f.tables)
        assert([5030021, 5030022, 5030023].every((id) => model.rules.get(id).supported))
        f.store.transact(f.session.id, 0, (s) => {
            // A late start from an owned but no longer fielded pet must not
            // receive credit merely because the pet is still in inventory.
            s.pets.find((p) => p.guid === pet.guid).hero_id = '0'
            for (const h of s.player.heros_info.heros) if (h.pet_id === pet.guid) h.pet_id = '0'
            const manager = activeFormationManager(s),
                current = manager.groups.find((g) => g.id === manager.cur_group)
            for (const h of current.heros) if (h.pet_id === pet.guid) h.pet_id = '0'
        })
        f.call('SkillStart', request(4))
        assert.equal(state().petSignatureUseProgress.counts[206], '101')
        const reward = f
            .call('AchievementReward', { u32: 5030021 })
            .find((p) => p.id === f.protocol.byName.get('CSProtoAchievementReward').id)
        assert.deepEqual(decode(reward).rewards, parseRewards(model.byId.get(5030021).reward))
        assert(state().achievements.entries[5030021].claimed)
        f.store.flushPending()
        assert.equal(JSON.parse(sql().state).petSignatureUseProgress.counts[206], '101')
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(state().petSignatureUseProgress.counts[206], '101', 'do not import the handbook floor again')
        assert(state().achievements.entries[5030021].claimed)
    } finally {
        f.store.close()
    }
})
