import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

test('11703 checks trial-only lesson membership before saving the arena group', () => {
    const f = petModelFixture('duel-lesson-members')
    try {
        const duel = f.tables.find('kibo_duel', 502)
        const group = {
            slot: 98,
            duel_id: duel.id,
            hero: String(f.tables.find('hero_interim', duel.trialRole).heroId),
            pet_guids: duel.kiboList.split('|').map((id) => ({ id, is_trial: true })),
        }
        const save = () => f.call('KiboDuelGroupChange', { type: 6, group })
        save()
        const before = f.state()
        group.pet_guids[0] = { id: '500518', is_trial: true }
        assert.throws(save, { code: ErrorCode.TrialPetNotExist })
        group.pet_guids[0] = group.pet_guids[1]
        assert.throws(save, { code: ErrorCode.KiboDuelGroupSamePet })
        assert.deepEqual(f.state().kiboDuelGroups, before.kiboDuelGroups)
        assert.deepEqual(f.state().player.group_mgrs, before.player.group_mgrs)
    } finally {
        f.store.close()
    }
})

test('10751 projects the actual fixed prefix and active trainer slots for 501 and 1003', () => {
    const f = petModelFixture('duel-lock-prefix')
    try {
        const ids = [500156, 500213, 500297, 500072, 500258]
        const owned = f.store.transact(f.session.id, 0, (s) =>
            grantRewards(
                f.tables,
                s,
                ids.map((itemid) => ({ itemtype: 5, itemid, itemnum: 1 })),
            ).map((p) => p.guid),
        )
        const decode = (packets, code) =>
            f.protocol.decode(f.protocol.byId.get(code).rsp, packets.find((p) => p.id === code).payload)
        const arenaOf = (packets) => decode(packets, 5008).group_mgrs.find((m) => m.type === 6)
        const prepare = (id) => {
            const packets = f.call('KiboDuelGetGroup', { u32: id })
            const arena = arenaOf(packets)
            const saved = arena.groups.find((g) => g.id === 0)
            const group = f.protocol.decode('cs.PetDuelGroupInfo', Buffer.from(saved.pet_duel_group_info, 'base64'))
            assert.notEqual(group.hero, '0')
            assert.equal(saved.control, group.hero)
            assert.deepEqual(saved.heros, [{ hero_id: group.hero, pet_id: '0' }])
            assert.deepEqual(
                decode(packets, 10740).groups.find((g) => g.slot === 0),
                group,
            )
            return group
        }
        // 20261211002946:161. Three trial members followed by five owned members.
        const full = prepare(501)
        assert.equal(full.index, 8)
        assert.deepEqual(
            full.pet_guids.map((p) => p.id),
            ['500135', '10383', '10384', ...owned],
        )
        assert.deepEqual(
            full.hero_skills.map((s) => s.skill_id),
            [19999903, 19999905],
        )
        // 20261211220900:27,47. Selecting own members must not grow the prefix.
        const mixed = prepare(1003)
        assert.equal(mixed.index, 4)
        assert.deepEqual(
            mixed.pet_guids.map((p) => p.id),
            ['10031', '10032', '10033', '10034', '0', '0', '0', '0'],
        )
        assert.deepEqual(
            mixed.hero_skills.map((s) => s.skill_id),
            [19999901, 19999902],
        )
        const defaults = structuredClone(mixed)
        for (let i = 4; i < 8; i++) mixed.pet_guids[i] = { id: owned[i - 4], is_trial: false }
        const invalid = structuredClone(mixed)
        invalid.index = 1
        invalid.pet_guids[3] = { id: owned[4] }
        assert.throws(() => f.call('KiboDuelGroupChange', { type: 6, group: invalid }), {
            code: ErrorCode.InvalidArgument,
        })
        mixed.hero_skills = []
        f.store.transact(f.session.id, 0, (s) =>
            grantRewards(f.tables, s, [{ itemtype: 1, itemid: 107002, itemnum: 1 }]),
        )
        const alternate = f.state().player.heros_info.heros.find((hero) => hero.conf_id === 107002 && !hero.trail)
        assert(alternate)
        mixed.hero = alternate.guid
        const edited = f.call('KiboDuelGroupChange', { type: 6, group: mixed })
        const updated = arenaOf(edited).groups.find((g) => g.id === 0)
        assert.deepEqual(updated.heros, [{ hero_id: alternate.guid, pet_id: '0' }])
        assert.equal(updated.control, alternate.guid)
        assert.equal(
            f.protocol.decode('cs.PetDuelGroupInfo', Buffer.from(updated.pet_duel_group_info, 'base64')).hero,
            alternate.guid,
        )
        assert.equal(f.state().kiboDuelGroups[0].index, 4)
        assert.deepEqual(
            f.state().kiboDuelGroups[0].pet_guids.map((p) => p.id),
            mixed.pet_guids.map((p) => p.id),
        )
        const preset = f.call('KiboDuelGroupChange', { type: 6, group: { ...mixed, slot: 1, index: 0 } })
        assert.equal(arenaOf(preset).groups.find((g) => g.id === 1).control, alternate.guid)
        const ordinary = f.state().kiboDuelGroups[1]
        // Also cover the previous local save with kiboLock=1 copied to index.
        f.store.transact(f.session.id, 0, (s) => {
            s.kiboDuelGroups[0].index = 1
            s.kiboDuelGroups[98].index = 1
        })
        assert.deepEqual(prepare(1003), defaults)
        const groups = f.state().kiboDuelGroups
        assert.equal(groups[0].index, 4)
        assert.equal(groups[98].index, 4)
        assert.deepEqual(groups[1], ordinary)
        const trial = f.call('KiboDuelGetGroup', { u32: 502 })
        const manager = arenaOf(trial)
        const lesson = manager.groups.find((g) => g.id === 0)
        assert.equal(lesson.control, '0')
        assert.deepEqual(lesson.heros, [])
        // 5008 merges group rows by id. An unchanged preset stays in the client cache.
        assert(!manager.groups.some((g) => g.id === 1))
        const saved = f.state().player.group_mgrs.find((m) => m.type === 6)
        assert.equal(saved.groups.find((g) => g.id === 1).control, alternate.guid)
    } finally {
        f.store.close()
    }
})
