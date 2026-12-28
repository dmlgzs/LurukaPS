import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { arenaTiming } from '../src/npc-kibo-clock.js'

test('current trainer action-point tracks use current encounters and actual cast/tick packets without the retired skill table', () => {
    const f = petModelFixture('trainer-skills-current')
    let now = 1800000000
    f.game.clock = () => now
    const state = () => f.state(),
        run = () => state().combat.npcDuel,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        const config = JSON.parse(
                fs.readFileSync(new URL('../configs/npc-arena-trainer-skills.json', import.meta.url)),
            ),
            current = new Set(
                f.tables.get('kibo_duel').flatMap((r) => String(r.skillList).split('|').filter(Boolean).map(Number)),
            )
        assert.equal(config.source_kind, 'current-v6-mmap')
        assert.deepEqual(Object.keys(config.skills).map(Number).sort(), [...current].sort())
        assert.equal(config.skills[19999903].effects[0].value, 2)
        assert.equal(config.skills[19999903].effects[0].frame, 16)
        assert.equal(config.skills[19999904].effects[0].value, -0.5)
        assert.equal(config.skills[19999904].effects[0].duration_ms, 10000)
        let pets
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const old = new Set(s.pets.map((p) => p.guid))
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 8 }])
            pets = s.pets.filter((p) => !old.has(p.guid)).map((p) => p.guid)
        })
        f.call('KiboDuelGetGroup', { u32: 2001 })
        const selected = [19999903, 19999904].map((skill_id, i) => ({
            skill_id,
            skill_lv: 1,
            skill_slot: 701 + i,
            type: 1,
        }))
        f.call('KiboDuelGroupChange', {
            type: 6,
            group: {
                ...structuredClone(state().kiboDuelGroups[0]),
                slot: 1,
                duel_id: 2001,
                hero_skills: selected,
                pet_guids: pets.map((id) => ({ id, is_trial: false })),
            },
        })
        f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 1 })
        f.call('MultiCampaignCreate', { dungeon_id: f.tables.find('kibo_duel', 2001).dungeonId })
        f.call('MultiCampaignPlayerLoaded')
        f.call('MultiCampaignPlayerLoadFinish')
        f.call('KiboDuelArenaFirstConfirmReq')
        now = Math.ceil(run().intro_until)
        f.game.tickArena(f.session.id, f.session)
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        assert.deepEqual(run().trainer_skill_infos, selected)
        const pet = Object.values(run().actors).find((a) => a.camp === 1)
        f.call('KiboDuelArenaSummonReq', {
            pet_guid: pet.uuid,
            source_pet_guid: pet.source_guid,
            pos: run().positions.selfSummon.pos,
            angle: pet.angle,
        })
        const start = (id, index) => ({
            unit_id: run().trainer_guid,
            skill: { skill_id: id, slot: selected.find((s) => s.skill_id === id).skill_slot },
            op_time: String(BigInt(now) * 1000n),
            verify_info: { battle_index: String(index), source_type: 1 },
        })
        const request = start(19999903, 90),
            points = run().energy[1].points
        f.call('SkillStart', request)
        const accepted = structuredClone(run().trainer_skills)
        assert.equal(accepted[19999903].charges, 2)
        assert.equal(run().energy[1].points, points, 'frame16 is not paid at cast receipt')
        f.call('SkillStart', request)
        assert.deepEqual(run().trainer_skills, accepted)
        assert.equal(run().trainer_effects.filter((e) => e.kind === 'points').length, 1)
        const before = structuredClone(state()),
            disk = sql(),
            packet = f.game.packet
        now++
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'SCProtoKiboDuelArenaActionPointSync') throw Error('current-trainer-point-codec')
                return packet.call(this, name, ...args)
            }
            assert.throws(() => f.game.tickArena(f.session.id, f.session), /current-trainer-point-codec/)
            assert.deepEqual(state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.game.packet = packet
        }
        const packets = f.game.tickArena(f.session.id, f.session),
            timing = arenaTiming(f.tables, 2001)
        assert(packets.some((p) => p.id === f.protocol.byName.get('SCProtoKiboDuelArenaActionPointSync').id))
        assert(
            Math.abs(run().energy[1].points - Math.min(timing.max, points + 200 + 100 / timing.schedule[0].interval)) <
                1e-6,
        )
        const paid = run().energy[1].points
        f.game.tickArena(f.session.id, f.session)
        assert.equal(run().energy[1].points, paid)
        f.call('SkillStart', start(19999904, 91))
        now++
        f.game.tickArena(f.session.id, f.session)
        assert(run().trainer_effects.some((e) => e.kind === 'interval_percent' && e.value === -0.5))
        assert.equal(run().trainer_skills[19999904].charges, 2)
        f.call('MultiCampaignQuit')
        assert.equal(state().combat?.npcDuel, undefined)
        assert.equal(state().multiCampaign, undefined)
    } finally {
        f.store.close()
    }
})
