import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { applyArenaCast, arenaSpConfig } from '../src/npc-kibo-sp.js'

function startCast(f, petId) {
    f.prepare()
    f.call('GMCommands', { cmds: [{ command: Buffer.from('give 5 ' + petId + ' 1').toString('base64') }] })
    const pet = f.state().pets.find((p) => p.config_id === petId)
    const group = structuredClone(f.state().kiboDuelGroups[0])
    group.pet_guids[7] = { id: pet.guid, is_trial: false }
    f.call('KiboDuelGroupChange', { type: 6, group })
    f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    f.call('MultiCampaignPlayerLoaded')
    f.call('MultiCampaignPlayerLoadFinish')
    f.call('KiboDuelArenaSetFirstReq', { pet_guid: pet.guid })
    f.call('KiboDuelArenaFirstConfirmReq')
    f.advance(Math.ceil(f.state().combat.npcDuel.intro_until * 1000) - f.nowMs)
    f.tick()
    f.call('ControlMapAI', { control_type: 0, status: 1 })
    const skill = arenaSpConfig(f.tables, petId).ultimate
    let uuid
    f.store.transact(f.session.id, 0, (state) => {
        const run = state.combat.npcDuel,
            actor = Object.values(run.actors).find((a) => a.source_guid === pet.guid)
        uuid = actor.uuid
        assert(run.in_fight[uuid])
        run.pet_sp[uuid] = { at: f.nowMs, lock_until: 0, milli: skill.logic.kiBoSpMax * 1000 }
        applyArenaCast({ state, tables: f.tables, now: f.nowMs / 1000 }, actor, skill)
    })
    return { uuid, skill }
}

test('a long arena cast expires at ten campaign seconds across world pause and rolls back a failed stop', () => {
    const f = npcArenaFixture('arena-long-timeout', 1003)
    try {
        const { uuid, skill } = startCast(f, 500752)
        const run = () => f.state().combat.npcDuel
        f.advance(2000)
        f.call('GamePause', { operate: true, game_time: String(f.nowMs) })
        f.advance(4000)
        f.call('GamePause', { operate: false, game_time: String(f.nowMs) })
        f.advance(7980)
        assert(!f.tick().some((p) => p.id === 11103))
        f.advance(20)
        const before = structuredClone(f.state()),
            original = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoSkillStopSync') throw Error('timeout-codec')
                return original.call(this, name, ...args)
            }
            assert.throws(() => f.tick(), /timeout-codec/)
            assert.deepEqual(f.state(), before)
        } finally {
            f.game.packet = original
        }
        assert.deepEqual(f.decode(f.tick(), 'CSProtoSkillStopSync'), [
            { unit_id: uuid, skill_id: skill.skill_id, op_time: String(f.nowMs) },
        ])
        assert(run().arena_casts[uuid].ended)
        f.advance(50)
        assert(!f.tick().some((p) => p.id === 11103))
    } finally {
        f.close()
    }
})
