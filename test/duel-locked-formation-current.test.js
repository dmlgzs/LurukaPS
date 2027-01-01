import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

import { arenaAttributePayload } from '../src/handlers/kibo-duel.js'

test('10740 cold login uses table-known teaching IDs in both formation copies', (t) => {
    const f = petModelFixture('lesson-cross-login')
    t.after(() => f.store.close())
    f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    f.call('KiboDuelGetGroup', { u32: 502 })
    assert.equal(f.state().kiboDuelGroups[98].pet_guids[0].id, '11085')
    const packets = f.call('EnterGame', { open_id: f.name }, {})
    const snapshot = f.protocol.decode(f.protocol.byId.get(10740).rsp, packets.find((p) => p.id === 10740).payload)
    const manager = f.state().player.group_mgrs.find((m) => m.type === 6)
    for (const slot of [0, 98]) {
        const group = snapshot.groups.find((g) => g.slot === slot)
        const blob = manager.groups.find((g) => g.id === slot).pet_duel_group_info
        assert.deepEqual(
            group.pet_guids.map((p) => p.id),
            f.tables.find('kibo_duel', 502).kiboList.split('|'),
        )
        assert.deepEqual(
            f.protocol.decode('cs.PetDuelGroupInfo', Buffer.from(blob, 'base64')).pet_guids,
            group.pet_guids,
        )
    }
})
test('10751 prepares lesson 502 from the current table unless grid trials are requested', (t) => {
    const f = petModelFixture('lesson-prepare')
    t.after(() => f.store.close())
    const prepare = () => {
        const packets = f.call('KiboDuelGetGroup', { u32: 502 })
        return f.protocol
            .decode(f.protocol.byId.get(10740).rsp, packets.find((p) => p.id === 10740).payload)
            .groups.find((g) => g.slot === 98)
            .pet_guids.slice(0, 3)
            .map((p) => Number(p.id))
    }
    assert.deepEqual(prepare(), [10085, 500260, 500399])
    f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    assert.deepEqual(prepare(), [11085, 11260, 11399])
    assert.equal(f.tables.find('trial_pet', 10085).trialPetLevel, 5)
})
test('11701 and 9510 carry the submitted teaching templates into battle without owning them', (t) => {
    const f = petModelFixture('lesson-new-trials')
    t.after(() => f.store.close())
    assert.equal(f.protocol.byName.get('CSProtoKiboDuelGroupChange').id, 11701)
    const old = structuredClone(f.state().pets)
    const save = (id, ids) => {
        const row = f.tables.find('kibo_duel', id)
        const group = {
            slot: 98,
            duel_id: id,
            index: 0,
            hero: String(f.tables.find('hero_interim', row.trialRole).heroId),
            pet_guids: ids.map((id) => ({ id: String(id), is_trial: true })),
            hero_skills: row.skillList
                .split('|')
                .map((x, i) => ({ skill_id: Number(x), skill_slot: 701 + i, skill_lv: 1, type: 1 })),
        }
        f.call('KiboDuelGroupChange', { type: 6, group })
    }
    const first = [11085, 11260, 11399, 500065, 500026, 500001, 500035, 500093]
    save(502, first)
    assert.throws(() => save(502, [10085, ...first.slice(1)]), { code: ErrorCode.TrialPetNotExist })
    const second = [11085, 11260, 11518, 11035, 11068, 500048, 500004, 500093]
    save(503, second)
    f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 98 })
    const entered = f.call('MultiCampaignCreate', { dungeon_id: 40009 })
    const state = f.state()
    assert.deepEqual(
        state.kiboDuelGroups[0].pet_guids.map((p) => Number(p.id)),
        second,
    )
    const infos = arenaAttributePayload(f.tables, state).infos
    assert.deepEqual(
        infos.slice(0, 5).map((p) => [p.pet_conf_id, p.pet_lv]),
        [500085, 500260, 500518, 500035, 500068].map((id) => [id, 6]),
    )
    assert.equal(infos[5].pet_lv, f.tables.find('trial_pet', 500048).trialPetLevel)
    assert.deepEqual(state.pets, old)
    const read = (packets, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const templateRows = read(entered, 10007).infos
    const cards = read(entered, 11801).attr.infos
    const loaded = f.call('MultiCampaignPlayerLoaded')
    const self = read(loaded, 11700).player_info.find((p) => p.player_camp === 1)
    assert.deepEqual(self.attr.infos, cards)
    const actors = read(loaded, 11064).obj.filter((a) => a.obj.obj_type === 20)
    const hand = read(f.call('MultiCampaignPlayerLoadFinish'), 11804)
    assert.deepEqual(
        hand.pet_guids,
        cards.map((p) => p.pet_guid.guid),
    )
    const entities = f.state().combat.entities
    for (const [index, row] of cards.entries()) {
        const template = templateRows[index]
        assert.equal(Number(template.pet_guid.id), second[index])
        assert.equal(row.pet_guid.id, template.pet_guid.guid)
        assert.equal(row.pet_lv, infos[index].pet_lv)
        assert.deepEqual(row.skills, template.skills)
        const matches = actors.filter(
            (a) => a.obj.obj_data[0].cli_battle_data.pet_base_data.source_pet_guid === row.pet_guid.guid,
        )
        assert.equal(matches.length, 1)
        assert.equal(matches[0].lv, row.pet_lv)
        assert.equal(entities[matches[0].agent_uid].level, row.pet_lv)
    }
})

test('11701 checks trial-only lesson membership before saving the arena group', () => {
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
