import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { combatState } from '../src/combat-state.js'
import { createPets } from '../src/pets.js'
import { arenaTrainerVitals } from '../src/npc-kibo-trainer.js'

test('9602 publishes both loading stages and a single timed first hand only after both rosters', (t) => {
    const f = npcArenaFixture('duel-ready-1003', 1003)
    t.after(() => f.close())
    f.prepare()
    f.advance(250)
    const entry = f.nowMs
    const phasePackets = (frames) =>
        frames.map((p) => p.id).filter((id) => [11805, 11800, 11814, 11802, 11804].includes(id))
    const load = () => f.call('MultiCampaignPlayerLoadFinish')
    assert.deepEqual(phasePackets(f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })), [])
    f.advance(1115)
    assert.deepEqual(phasePackets(f.call('MultiCampaignPlayerLoaded')), [])
    f.advance(5581)
    const before = structuredClone(f.state())
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(11804).rsp) throw Error('ready-hand-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(load, /ready-hand-codec/)
        assert.deepEqual(f.state(), before)
    } finally {
        f.protocol.encode = encode
    }
    const ready = load()
    assert.deepEqual(phasePackets(ready), [11805, 11800, 11800, 11814, 11802, 11802, 11804, 11800])
    const stages = f.decode(ready, 'SCProtoKiboDuelArenaInfoSync')
    assert.deepEqual(
        stages.map((s) => s.status),
        [1, 2, 3],
    )
    assert.equal(stages[0].status_elapsed_time, '6696')
    assert.equal(stages[0].status_endtime, String(Math.floor(entry / 1000) + 90))
    assert.equal(stages[1].status_endtime, '0')
    const point = f.decode(ready, 'SCProtoKiboDuelArenaActionPointSync')[0]
    assert.equal(point.next_recover_time, String(f.nowMs))
    const until = f.state().combat.npcDuel.first_until
    assert.equal(
        until,
        f.nowMs / 1000 +
            Number(f.tables.get('game').find((r) => r.title === 'KIBO_DUEL_ARENA_MODE_FIRST_KIBO_TIME').value),
    )
    assert.equal(f.state().combat.npcDuel.energy, undefined)
    f.advance(1000)
    assert.deepEqual(phasePackets(load()), [])
    assert.equal(f.state().combat.npcDuel.first_until, until)
})

test('arena trainer HP matches the two observed bars without removing soul modifiers from the roster', (t) => {
    const f = npcArenaFixture('trainer-bars-samples', 1003)
    t.after(() => f.close())
    const actor = {
        modules: [
            {
                module_type: 1,
                sub_modules: [
                    {
                        attrs: {
                            attrs: [
                                { attr_id: 5, attr_val: '2710000' },
                                { attr_id: 1005, attr_val: '493' },
                                { attr_id: 2005, attr_val: '1542' },
                            ],
                        },
                    },
                ],
            },
        ],
    }
    for (const [total, hp] of [
        ['18703653', 3219],
        ['19090650', 3260],
    ]) {
        const info = {
            attrs: {
                attrs: [
                    { attr_id: 5, attr_val: total },
                    { attr_id: 6, attr_val: '100' },
                    { attr_id: 1005, attr_val: '493' },
                    { attr_id: 2005, attr_val: '1542' },
                ],
            },
        }
        assert.deepEqual(arenaTrainerVitals(f.tables, info, actor), { hp, sp: 100, alive_state: 0 })
        assert.equal(info.attrs.attrs[0].attr_val, total)
    }
})

test('9510 and 11850 publish arena trainer bars after the new scene and restore world vitals on 9511', (t) => {
    const f = npcArenaFixture('trainer-bars-current', 1003)
    t.after(() => f.close())
    f.prepare()
    const hero = f.state().kiboDuelGroups[0].hero
    const saved = () => f.state().player.heros_info.battle_infos.find((info) => info.hero_id === hero)
    f.store.transact(f.session.id, 0, (s) => {
        const row = s.player.heros_info.battle_infos.find((info) => info.hero_id === hero)
        row.hp = 153
        row.sp = 16
    })
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const checkWorld = () => assert.deepEqual([saved().hp, saved().sp], [153, 16])
    const checkEntry = (frames) => {
        const run = f.state().combat.npcDuel
        const cut = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 256)
        const roster = frames.findIndex((p) => p.id === 11801)
        const team = frames.findIndex((p) => p.id === 11823)
        assert(cut >= 0 && cut < team && team < roster)
        const bars = frames
            .slice(team + 1, roster)
            .filter((p) => p.id === 10009)
            .map((p) => decode(p).infos[0])
        assert.deepEqual(
            bars.map((info) => info.uuid),
            [run.enemy_attributes.hero_info.hero_guid, hero],
        )
        assert.deepEqual([bars[0].hp, bars[0].sp, bars[0].alive_state], [1, 1, 0])
        assert.ok(bars[1].hp > 153)
        assert.deepEqual([bars[1].sp, bars[1].alive_state], [100, 0])
        checkWorld()
    }
    const checkLeave = (frames) => {
        const withdrawn = frames.findIndex((p) => p.id === 11065)
        const cut = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 256)
        assert(withdrawn >= 0 && cut > withdrawn)
        const own = frames
            .slice(withdrawn + 1, cut)
            .filter((p) => p.id === 10009)
            .flatMap((p) => decode(p).infos)
            .find((row) => row.uuid === hero)
        assert.deepEqual([own?.hp, own?.sp], [153, 16])
        checkWorld()
    }
    const enter = () => f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    const before = structuredClone(f.state())
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, value, ...args) {
            if (type === this.byId.get(10009).rsp && value.infos?.some((r) => r.uuid === hero && r.sp === 100))
                throw Error('trainer-status-encode')
            return encode.call(this, type, value, ...args)
        }
        assert.throws(enter, /trainer-status-encode/)
        assert.deepEqual(f.state(), before)
    } finally {
        f.protocol.encode = encode
    }
    checkEntry(enter())
    f.ready()
    f.call('KiboDuelSurrender')
    const restart = f.call('MultiCampaignRestart')
    checkLeave(restart)
    checkEntry(restart)
    assert.deepEqual(
        f.call('MultiCampaignRestart').filter((p) => p.id === 10009),
        [],
    )
    f.call('MultiCampaignPlayerLoaded')
    checkLeave(f.call('MultiCampaignQuit'))
})

test('9511 after NPC rematch restores the original party between leaving the arena and entering the world', (t) => {
    const f = npcArenaFixture('npc-restore-1003', 1003)
    t.after(() => f.close())
    f.prepare()
    const edit = (fn) => f.store.transact(f.session.id, 0, fn)
    edit((s) => {
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10045)))
        createPets(f.tables, s, 500001, 1)
    })
    const pet = f.state().pets.at(-1)
    const main = f.state().player.heros_info.heros.find((h) => h.type === 1 && !h.trail)
    f.call('WearPet', { hero_guid: main.guid, pet_guid: pet.guid })
    edit((s) => {
        const b = combatState(s, Math.floor(f.nowMs / 1000))
        b.petSp = { [pet.guid]: 20 }
        b.friendlyPets = {
            [pet.guid]: {
                version: 1,
                uuid: pet.guid,
                hp: 112,
                max_hp: 1000,
                alive_state: 0,
                remaining: 0,
                duration: 30,
            },
        }
    })
    const origin = f.state().world.map_id
    const enter = () => f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    const entry = enter()
    const arena = f.state().world.map_id
    f.ready()
    f.call('KiboDuelSurrender')
    f.call('MultiCampaignRestart')
    f.call('MultiCampaignPlayerLoaded')
    const published = f.state().combat.npcDuel
    const out = f.call('MultiCampaignQuit')
    const [withdraw] = f.decode(out, 'SCProtoBatchControlOwnerChangeNtf')
    assert.deepEqual(
        withdraw.del_data.map((row) => row.agent_uid),
        Object.keys(published.actors),
    )
    assert.equal(f.decode(out, 'SCProtoBatchObjDisappearNtf')[0].obj.length, 17)
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const vital = out.findIndex(
        (p) => p.id === 10009 && decode(p).infos.some((v) => v.uuid === pet.guid && v.hp === 112 && v.sp === 20),
    )
    assert(vital >= 0, 'the world pet must be restored before map entry')
    const maps = (frames) =>
        f
            .decode(frames, 'CSProtoWorldMapSync')
            .filter((v) => [6, 256].includes(v.cmd))
            .map((v) => [v.cmd, v.map_id])
    assert.deepEqual(maps(entry), [
        [6, origin],
        [256, arena],
    ])
    assert.deepEqual(maps(out), [
        [6, arena],
        [256, origin],
    ])
    for (const [packets, mode] of [
        [entry, 23],
        [out, 1],
    ]) {
        const notifications = packets.filter(
            (p) => p.id === 11055 || p.id === 9142 || (p.id === 9103 && decode(p).cmd === 256),
        )
        assert.deepEqual(
            notifications.map((p) => p.id),
            [9103, 11055, 9142],
        )
        assert.equal(decode(notifications[1]).mode, mode)
        assert.equal(decode(notifications[2]).is_server_damage, false)
    }
    const quit = out.findIndex((p) => p.id === 9511),
        leave = out.findIndex((p) => p.id === 9103 && decode(p).cmd === 6),
        cut = out.findIndex((p) => p.id === 9103 && decode(p).cmd === 256)
    assert(quit >= 0 && quit < leave && leave < vital && vital < cut)
    const revoke = out.findIndex((p) => p.id === 11069),
        disappear = out.findIndex((p) => p.id === 11065)
    assert(leave < revoke && revoke < disappear && disappear < vital)
    assert.equal(f.state().combat.petSp[pet.guid], 20)
    assert(!f.state().combat.npcDuel)
    enter()
    f.coldLogin()
    assert.equal(f.state().world.map_id, origin)
    assert.equal(f.state().combat.friendlyPets[pet.guid].hp, 112)
    assert.equal(f.state().combat.petSp[pet.guid], 20)
})

test('11850 reloads the same arena before ACK and waits for9596 and9602 before starting FIRST', () => {
    const f = npcArenaFixture('npc-restart-current', 1003)
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        f.call('KiboDuelSurrender')
        const before = structuredClone(f.state()),
            old = before.combat.npcDuel
        assert.equal(before.multiCampaign.arena_status, 7)
        const packets = f.call('MultiCampaignRestart')
        const cut = packets.findIndex(
            (p) => p.id === 9103 && f.protocol.decode('cs.WorldMapNotify', p.payload).cmd === 256,
        )
        assert(cut >= 0 && cut < packets.findIndex((p) => p.id === 11850))
        assert.deepEqual(
            f.decode(packets, 'CSProtoWorldMapSync').map((p) => [p.cmd, p.map_id]),
            [
                [6, old.map_id],
                [256, old.map_id],
            ],
        )
        assert.deepEqual(
            f.decode(packets, 'CSProtoSceneModeChange').map((p) => p.mode),
            [23],
        )
        const sceneMode = packets.findIndex((p) => p.id === 11055)
        const mode = packets.findIndex((p) => p.id === 9142)
        assert(cut < sceneMode && sceneMode < mode)
        assert(mode > cut && mode < packets.findIndex((p) => p.id === 11850))
        assert.deepEqual(f.decode(packets, 'SCProtoServerDamageModeSync'), [{ is_server_damage: false }])
        assert(packets.some((p) => p.id === 11823))
        assert(!packets.some((p) => [11700, 11064, 11800].includes(p.id)))
        assert.equal(f.state().combat.npcDuel.generation, old.generation + 1)
        const trainerGuid = old.enemy_attributes.hero_info.hero_guid
        const freshRun = f.state().combat.npcDuel
        assert.equal(freshRun.enemy_attributes.hero_info.hero_guid, trainerGuid)
        const removed = f.decode(packets, 'SCProtoBatchObjDisappearNtf').flatMap((p) => p.obj.map((o) => o.agent_uid))
        assert(removed.includes(trainerGuid))
        const batches = f.decode(packets, 'SCProtoBatchControlOwnerChangeNtf')
        assert.equal(batches.length, 1)
        assert.deepEqual(
            batches[0].del_data.map((row) => row.agent_uid),
            Object.keys(old.actors),
        )
        assert(!packets.some((p) => p.id === 11068))
        assert(packets.findIndex((p) => p.id === 11069) < packets.findIndex((p) => p.id === 11065))
        // The same NPC can send its previous OnStop during the reload.
        const late = f.call('KiboDuelPlaySummonActionFinish', { uuid: trainerGuid })
        assert(!late.some((p) => p.id === 11811))
        assert.deepEqual(f.state().combat.npcDuel.summon_actions, freshRun.summon_actions)
        assert.equal(f.state().multiCampaign.arena_status, 2)
        assert.deepEqual(f.state().worldHistory, before.worldHistory)
        assert.deepEqual(f.state().kiboDuelRecords, before.kiboDuelRecords)
        assert.equal(f.state().kiboDuelLoadingCompleteAt, undefined)
        assert(!f.call('MultiCampaignRestart').some((p) => p.id === 9103))
        assert.throws(() => f.call('MultiCampaignPlayerLoadFinish'), /not been published/)
        const loaded = f.call('MultiCampaignPlayerLoaded')
        assert(loaded.some((p) => p.id === 11700))
        const entities = f
            .decode(loaded, 'SCProtoBatchObjAppearNtf')
            .flatMap((p) => p.obj)
            .filter((p) => p.obj.obj_type === 20)
        assert.equal(entities.length, 16)
        assert(entities.every((p) => !old.actors[p.agent_uid]))
        assert(!f.call('MultiCampaignPlayerLoaded').some((p) => p.id === 11064))
        const ready = f.call('MultiCampaignPlayerLoadFinish')
        assert.deepEqual(
            f.decode(ready, 'SCProtoKiboDuelArenaInfoSync').map((p) => p.status),
            [1, 2, 3],
        )
        assert.equal(f.decode(ready, 'SCProtoKiboDuelArenaCardInfoSync').at(-1).pet_guids.length, 8)
        const initial = f.decode(ready, 'SCProtoKiboDuelArenaActionPointSync')
        assert.equal(initial.length, 1)
        assert.equal(initial[0].current_points, 100)
        assert.equal(initial[0].max_points, 300)
        assert.equal(f.state().combat.npcDuel.energy, undefined)
        assert.equal(f.decode(ready, 'SCProtoKiboDuelArenaFirstInfoSync')[1].pet_guid, '0')
        const trainer = f.decode(packets, 'SCProtoKiboDuelSingleInfoSync')[0].attr.hero_info
        const snapshots = f.decode(f.call('MapLoadFinish'), 'CSProtoSkillChgNtf')
        assert.equal(snapshots.length, 1)
        const [snapshot] = snapshots
        assert.equal(snapshot.guid, trainer.hero_guid)
        assert.equal(snapshot.force_flush, false)
        const ids = new Set(trainer.skills.map((s) => s.skill_id))
        assert.equal(snapshot.skill_info.length, ids.size)
        assert.deepEqual(new Set(snapshot.skill_info.map((s) => s.skill_id)), ids)
        const logic = new Map(f.tables.get('skillsub_logic').map((row) => [row.skillId, row]))
        for (const skill of snapshot.skill_info) {
            assert.equal(skill.segment, logic.get(skill.skill_id).coolDownCount)
            assert.equal(skill.cd_time_p, '0')
        }
        assert(!f.call('MapLoadFinish').some((p) => p.id === 10800))
        const selected = f.decode(ready, 'SCProtoKiboDuelArenaCardInfoSync').at(-1).pet_guids[1]
        f.call('KiboDuelArenaSetFirstReq', { pet_guid: selected })
        const confirmed = f.call('KiboDuelArenaFirstConfirmReq')
        assert.deepEqual(
            confirmed.map((p) => p.id).filter((id) => [11803, 11813, 11802, 11807, 11800].includes(id)),
            [11803, 11813, 11802, 11802, 11807, 11800],
        )
        const picks = f.decode(confirmed, 'SCProtoKiboDuelArenaFirstInfoSync')
        assert.equal(picks[0].pet_guid, selected)
        const opponent = Object.values(f.state().combat.npcDuel.actors).find((a) => a.camp === 2)
        assert.equal(picks[1].pet_guid, opponent.source_guid)
        f.advance(Math.ceil(f.state().combat.npcDuel.intro_until * 1000) - f.nowMs)
        f.tick()
        assert.equal(f.state().multiCampaign.arena_status, 4)
        const fresh = f.state().combat.npcDuel
        assert.equal(Object.keys(fresh.in_fight).length, 2)
        assert(
            Object.keys(fresh.in_fight).some(
                (id) => fresh.actors[id].camp === 1 && fresh.actors[id].source_guid === selected,
            ),
        )
    } finally {
        f.close()
    }
})
