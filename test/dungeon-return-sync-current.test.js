import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { fixture as cultivationFixture } from './cult-archive-fixture.js'
import { heroData } from '../src/player.js'
import { refreshBattleState, heroSkillSlotBindings } from '../src/battle.js'
import { grantRewards } from '../src/rewards.js'
import { combatState } from '../src/combat-state.js'

function checkSoloMode(f, frames, mode) {
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const notifications = frames.filter(
        (p) => p.id === 11055 || p.id === 9142 || (p.id === 9103 && decode(p).cmd === 256),
    )
    assert.deepEqual(
        notifications.map((p) => p.id),
        [9103, 11055, 9142],
    )
    assert.equal(decode(notifications[1]).mode, mode)
    assert.equal(decode(notifications[2]).is_server_damage, false)
}

function checkReturn(f, frames, expected, retired = []) {
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        cut = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 256),
        before = frames.slice(0, cut),
        attrs = before.filter((p) => p.id === 10006).flatMap((p) => decode(p).heros),
        infos = before.filter((p) => p.id === 10009).flatMap((p) => decode(p).infos),
        profile = before
            .filter((p) => p.id === 5008)
            .map(decode)
            .find((v) => v.heros_info?.heros.length)
    assert(cut >= 0, 'actual9503 publishes the world scene')
    assert(
        attrs.some((h) => h.hero_guid === expected.hero.guid),
        'world attributes are available before actor creation',
    )
    assert(profile, 'HeroManager profile cache is primed before CutWorld')
    assert.equal(profile.heros_info.heros.find((h) => h.guid === expected.hero.guid).hero_lv, expected.hero.hero_lv)
    const vital = infos.find((h) => h.uuid === expected.hero.guid)
    assert(vital)
    assert.equal(vital.reason, 0, 'official world return uses ordinary vital reason')
    for (const field of ['hp', 'sp', 'alive_state']) assert.equal(vital[field], expected.vital[field], field)
    assert(!attrs.some((h) => retired.includes(h.hero_guid)), 'retired copies cannot leak into world attributes')
    assert(!profile.heros_info.heros.some((h) => retired.includes(h.guid)))
    assert.equal(
        f.state().player.heros_info.heros.find((h) => h.guid === expected.hero.guid).hero_lv,
        expected.hero.hero_lv,
    )
    const stored = f.state().player.heros_info.battle_infos.find((h) => h.hero_id === expected.hero.guid)
    for (const field of ['hp', 'sp', 'alive_state']) assert.equal(stored[field], expected.vital[field])
}

function expectedHero(f, id) {
    const hero = f.state().player.heros_info.heros.find((h) => (id ? h.guid === id : h.type === 1 && !h.trail))
    return { hero, vital: f.state().player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid) }
}

test('9511 solo exit acknowledges departure before releasing the old map and does not invent a settlement', () => {
    const f = materialServerFixture('solo-material-quit-current', { layoutVersion: 5 })
    const encode = f.protocol.encode
    try {
        const account = f.store.db.prepare('SELECT account_id FROM players').get().account_id
        f.store.transact(account, 0, (s) => grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500024, itemnum: 1 }]))
        const hero = expectedHero(f).hero,
            pet = f.state().pets[0]
        f.call('QuickChangeGroupInfo', { type: 1, id: 1, infos: [{ hero_guid: hero.guid, pet_guid: pet.guid }] })
        checkSoloMode(f, f.begin(30101), 7)
        f.advance()
        const logic = new Map(f.tables.get('skillsub_logic').map((s) => [s.skillId, s]))
        const [id, slots] = [...heroSkillSlotBindings(f.tables, f.state(), hero)].find(
            ([id]) => logic.get(id)?.coolDownCount === 0 && logic.get(id).coolDown > 5000,
        )
        const begin = f.run().battle_start_time * 1000,
            deadline = String(begin + logic.get(id).coolDown)
        const verify_info = { source_type: 0, source_id: '0', battle_index: '0', related_index: '0' }
        f.call('SkillStart', {
            unit_id: hero.guid,
            skill: { skill_id: id, slot: [...slots][0], begin_time: String(begin), cd_time_p: deadline, segment: 0 },
            op_time: String(begin),
            verify_info,
        })
        f.call('SkillStop', { unit_id: hero.guid, skill_id: String(id), op_time: String(begin + 100), verify_info })
        f.store.transact(account, 0, (s) => {
            s.combat.petSp = { [pet.guid]: 37 }
            s.combat.friendlyPets = {
                [pet.guid]: {
                    version: 1,
                    uuid: pet.guid,
                    hp: 123,
                    max_hp: 1000,
                    alive_state: 0,
                    remaining: 0,
                    duration: 30,
                },
            }
        })
        f.advanceMs(5000)
        const prior = f.state(),
            run = f.run(),
            expected = expectedHero(f)
        const quit = () => f.call('MultiCampaignQuit')
        f.protocol.encode = function (type, data, ...args) {
            if (type === this.byId.get(9103).rsp && data.cmd === 256) throw Error('solo-exit-map')
            return encode.call(this, type, data, ...args)
        }
        assert.throws(quit, /solo-exit-map/)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), prior)
        const frames = quit()
        checkSoloMode(f, frames, 1)
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        const ordered = frames
            .filter((p) => [9605, 9511, 9513, 9103].includes(p.id))
            .map((p) => (p.id === 9103 ? decode(p).cmd : p.id))
        assert.deepEqual(ordered.slice(0, 5), [9605, 9511, 6, 9513, 256])
        const leave = decode(frames.find((p) => p.id === 9103))
        assert.equal(leave.map_id, run.map_id)
        assert.equal(leave.map_info.players[0].player_id, leave.player_id)
        assert.deepEqual(leave.map_info.players[0].move[0].pos, prior.world.pos)
        const idle = f.reply('CurMultiCampaignInfoSync', frames)
        assert.equal(idle.status, 1)
        assert.equal(idle.stage_id, run.entrust_id)
        assert.equal(idle.dungeon_scene_id, run.map_id)
        assert.equal(idle.map_id, 0)
        assert.equal(idle.line_id, 0)
        assert.equal(idle.star, 0)
        assert.equal(idle.end_time, '0')
        assert.equal(idle.clearance_time, '0')
        assert.equal(idle.reward_claimed_num, 0)
        assert.equal(f.state().world.map_id, run.return_world.map_id)
        assert(!f.run())
        assert(!f.state().materialDungeonRecords[30101])
        const departure = frames.findIndex(
            (p) => p.id === 10009 && decode(p).infos.some((v) => v.uuid === hero.guid && v.reason === 4),
        )
        assert(departure > frames.findIndex((p) => p.id === 9513))
        const vitals = decode(frames[departure]).infos
        assert.equal(vitals.find((r) => r.uuid === pet.guid).sp, 37)
        assert.equal(vitals.find((r) => r.uuid === hero.guid).hp, expected.vital.hp)
        checkReturn(f, frames.slice(departure + 1), expected)
        const cooldowns = (out) =>
            out
                .filter((p) => p.id === 10800)
                .map(decode)
                .filter((row) => row.guid === hero.guid)
                .flatMap((row) => row.skill_info.filter((s) => s.skill_id === id))
        assert.deepEqual(
            cooldowns(frames).map((r) => r.cd_time_p),
            [deadline, deadline],
        )
        assert.equal(f.state().combat.petSp[pet.guid], 37)
        assert.equal(f.state().combat.friendlyPets[pet.guid].hp, 123)
        assert.equal(f.state().combat.map_id, run.return_world.map_id)
        assert.deepEqual(f.state().combat.entities, {})
        assert.equal(cooldowns(f.call('MapLoadFinish'))[0].cd_time_p, deadline)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})

test('9503 ordinary commission carries the permanent pet and active cooldown across the map cut', (t) => {
    const f = materialServerFixture('ordinary-commission-party', { layoutVersion: 5 })
    t.after(() => f.close())
    const account = f.store.db.prepare('SELECT account_id FROM players').get().account_id
    f.store.transact(account, 0, (s) => {
        s.tasks = []
        s.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 }
        s.entrust.records[9] = {
            entrust_id: 9,
            entrust_star: 3,
            success_time: '1790000000',
            group_id: 2,
            difficulty_id: 0,
            entrust_start_bit: 7,
            first_reward_claimed: true,
        }
        grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500024, itemnum: 1 }])
    })
    const hero = expectedHero(f).hero,
        pet = f.state().pets.find((p) => p.config_id === 500024)
    f.call('QuickChangeGroupInfo', { type: 1, id: 1, infos: [{ hero_guid: hero.guid, pet_guid: pet.guid }] })
    checkSoloMode(f, f.call('EnterEntrust', { entrust_id: 10 }), 6)
    const run = f.run()
    assert.equal(run.dungeon_id, 31370)
    assert.equal(run.map_id, 6345)
    const logic = new Map(f.tables.get('skillsub_logic').map((row) => [row.skillId, row]))
    const [id, slots] = [...heroSkillSlotBindings(f.tables, f.state(), hero)].find(
        ([id]) => logic.get(id)?.coolDownCount === 0 && logic.get(id).coolDown > 5000,
    )
    const begin = run.start_time * 1000,
        deadline = String(begin + logic.get(id).coolDown)
    const verify_info = { source_type: 0, source_id: '0', battle_index: '0', related_index: '0' }
    f.call('SkillStart', {
        unit_id: hero.guid,
        skill: { skill_id: id, slot: [...slots][0], begin_time: String(begin), cd_time_p: deadline, segment: 0 },
        op_time: String(begin),
        verify_info,
    })
    f.call('SkillStop', { unit_id: hero.guid, skill_id: String(id), op_time: String(begin + 100), verify_info })
    f.store.transact(account, 0, (s) => {
        s.combat.petSp = { [pet.guid]: 37 }
        s.combat.friendlyPets = {
            [pet.guid]: {
                version: 1,
                uuid: pet.guid,
                hero_id: hero.guid,
                config_id: pet.config_id,
                hp: 123,
                max_hp: 1000,
                alive_state: 0,
                remaining: 0,
                duration: 20,
            },
        }
    })
    f.advanceMs(1000)
    const frames = f.call('CampaignQuit')
    checkSoloMode(f, frames, 1)
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const quit = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 6)
    const cut = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 256)
    assert(quit > frames.findIndex((p) => p.id === 9505) && cut > quit)
    const between = frames.slice(quit + 1, cut)
    const vitals = between.filter((p) => p.id === 10009).flatMap((p) => decode(p).infos)
    assert.deepEqual(
        vitals.filter((v) => v.uuid === pet.guid).map((v) => [v.hp, v.sp, v.reason]),
        [
            [123, 37, 0],
            [123, 37, 0],
        ],
    )
    assert.deepEqual(
        vitals.filter((v) => v.uuid === hero.guid).map((v) => v.reason),
        [4, 0],
    )
    assert.deepEqual(
        between
            .filter((p) => p.id === 10800)
            .map(decode)
            .filter((x) => x.guid === hero.guid)
            .flatMap((x) => x.skill_info.filter((s) => s.skill_id === id).map((s) => s.cd_time_p)),
        [deadline, deadline],
    )
    const state = f.state()
    assert.equal(state.combat.friendlyPets[pet.guid].hp, 123)
    assert.equal(state.combat.petSp[pet.guid], 37)
    assert.equal(state.combat.map_id, run.return_world.map_id)
    assert.deepEqual(state.combat.entities, {})
    assert(!state.entrust.records[10])
    assert(!frames.some((p) => [9605, 9513].includes(p.id)))
})

test('9503 solo commission return primes current party profiles and vitals before CutWorld with codec rollback', () => {
    const f = materialServerFixture('dungeon-return-commission-current')
    try {
        const account = f.store.db.prepare('SELECT account_id FROM players').get().account_id
        f.store.transact(account, 0, (s) => {
            s.tasks = []
            s.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 }
            s.entrust.records[3] = {
                entrust_id: 3,
                entrust_star: 3,
                success_time: '1790000000',
                group_id: 1,
                difficulty_id: 0,
                entrust_start_bit: 7,
                first_reward_claimed: true,
            }
        })
        f.call('EnterEntrust', { entrust_id: 4 })
        let restoredId
        f.store.transact(account, 0, (s) => {
            // Trusted legacy home-formation migration checkpoint. worldSync
            // must finish restoring its party before any return projection.
            const restored = heroData(108001, account)
            restored.hero_lv = 35
            restoredId = restored.guid
            s.player.heros_info.heros.push(restored)
            refreshBattleState(f.tables, s)
            s.homeFormationBackup = {
                type: 1,
                cur_group: 2,
                src: 0,
                groups: [
                    { id: 2, control: restored.guid, group_name: '', heros: [{ hero_id: restored.guid, pet_id: '0' }] },
                ],
            }
        })
        const before = structuredClone(f.state()),
            encode = f.protocol.encode,
            sql = () => f.store.db.prepare('SELECT revision,state FROM players').get(),
            oldSql = sql(),
            pending = structuredClone([...f.store.pending]),
            expected = expectedHero(f, restoredId)
        try {
            f.protocol.encode = function (type, value, ...args) {
                if (type === f.protocol.byId.get(5008).rsp && value.heros_info?.heros?.length)
                    throw Error('world-return-profile-codec')
                return encode.call(this, type, value, ...args)
            }
            assert.throws(() => f.call('CampaignQuit'), /world-return-profile-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), oldSql)
            assert.deepEqual([...f.store.pending], pending)
        } finally {
            f.protocol.encode = encode
        }
        const frames = f.call('CampaignQuit')
        assert.deepEqual(
            frames
                .filter((p) => p.id === 9505)
                .map((p) => f.protocol.decode(f.protocol.byId.get(9505).rsp, p.payload).status),
            [1],
        )
        checkReturn(f, frames, expected)
        assert(!f.state().entrust.run)
    } finally {
        f.close()
    }
})

test('9503 cultivation return restores permanent level and energy without copied examination actors in the pre-map snapshots', () => {
    const f = cultivationFixture('dungeon-return-cultivation-current')
    try {
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.activities[60001].growup.cur_growup_trail_stage = 1
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10100101)))
            const main = s.player.heros_info.heros.find((h) => h.type === 1 && !h.trail)
            main.hero_lv = 40
            main.hero_rank = 2
            s.player.heros_info.battle_infos.find((h) => h.hero_id === main.guid).sp = 73
        })
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        const expected = expectedHero(f),
            retired = f.state().cultTrial.heroes.map((h) => h.guid)
        assert(retired.length)
        assert.equal(expected.hero.hero_lv, 40)
        checkReturn(f, f.call('CampaignQuit'), expected, retired)
        assert(!f.state().cultTrial)
        assert(!f.state().player.group_mgrs.some((g) => g.type === 8))
    } finally {
        f.store.close()
    }
})

test('9503 archived examination returns the original pet after a restart and releases the outgoing scene first', (t) => {
    const f = cultivationFixture('cult-archive-return-pet')
    t.after(() => f.store.close())
    f.start()
    f.complete()
    f.call('ArchiveGrowupData', { activity_id: 60001, starting_id: 101, archive_id: 1 })
    f.call('ActivityGrowUpResetReq', { activity_id: 60001 })
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
        grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500024, itemnum: 1 }])
    })
    const pet = f.state().pets[0],
        hero = expectedHero(f).hero
    f.call('QuickChangeGroupInfo', { type: 1, id: 1, infos: [{ hero_guid: hero.guid, pet_guid: pet.guid }] })
    f.store.transact(f.session.id, 0, (s) => {
        const battle = combatState(s, 1800000000)
        battle.petSp = { [pet.guid]: 37 }
        battle.friendlyPets = {
            [pet.guid]: {
                version: 1,
                uuid: pet.guid,
                hp: 123,
                max_hp: 1000,
                alive_state: 0,
                remaining: 0,
                duration: 30,
            },
        }
    })
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const maps = (packets) =>
        packets
            .filter((p) => p.id === 9103)
            .map((p) => decode(p))
            .map(({ cmd, map_id }) => [cmd, map_id])
    const origin = f.state().world.map_id
    const entry = f.call('EnterCultTrial', { activity_id: 60001, trial_id: 306, archive_id: 1 })
    const scene = f.state().cultTrial.map_id
    assert(!f.state().combat.friendlyPets?.[pet.guid])
    const retry = f.call('ReEnterCultTrial')
    const expected = expectedHero(f),
        copies = f.state().cultTrial.pets.map((p) => p.guid)
    const frames = f.call('CampaignQuit')
    const vitals = frames
        .filter((p) => p.id === 10009)
        .flatMap((p) => decode(p).infos)
        .find((r) => r.uuid === pet.guid)
    assert.deepEqual([vitals?.hp, vitals?.sp], [123, 37])
    assert.deepEqual(
        maps(entry).filter(([cmd]) => [6, 256].includes(cmd)),
        [
            [6, origin],
            [256, scene],
        ],
    )
    assert(!maps(retry).some(([cmd]) => cmd === 6))
    assert.deepEqual(
        maps(frames).filter(([cmd]) => [6, 256].includes(cmd)),
        [
            [6, scene],
            [256, origin],
        ],
    )
    const exit = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 6)
    assert(frames.findIndex((p) => p.id === 9505 && decode(p).status === 1) >= 0)
    assert(exit > frames.findIndex((p) => p.id === 9505) && exit < frames.findIndex((p) => p.id === 10009))
    checkReturn(f, frames, expected, copies)
    assert.equal(f.state().combat.friendlyPets[pet.guid].hp, 123)
    assert(!copies.some((guid) => f.state().combat.petSp[guid] !== undefined))
})
