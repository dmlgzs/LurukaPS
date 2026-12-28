import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { sealArenaScoreOutcome } from '../src/npc-kibo-outcome-time.js'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('10740 keeps NPC prerequisites separate from area level and unlocks only the next difficulty on victory', () => {
    const f = npcArenaFixture('npc-duel-level-locks', 1002)
    try {
        const sync = (packets) => f.decode(packets, 'CSProtoKiboDuelGroupInfoSync').at(-1)
        const locked = (packets) => new Set(sync(packets).locked_kibo_duel)
        // Official 20261215214826:45. This account has only beaten 501 and 1003.
        const observed = new Set([
            1088, 1082, 1080, 1079, 1083, 1086, 1087, 1081, 1084, 1100, 1099, 1098, 1085, 1097, 1096, 1095, 1093, 1094,
            1092, 1091, 1090, 1089,
        ])
        assert.deepEqual(locked(f.coldLogin()), observed)
        const second = f.tables.find('kibo_duel', 1080)
        const enter = () => f.call('MultiCampaignCreate', { dungeon_id: second.dungeonId })
        assert.throws(enter, { code: ErrorCode.KiboDuelAreaLvl })
        const level = (lvl) =>
            f.store.transact(f.session.id, 0, (s) => {
                s.kiboDuelAreas = { 1: { id: 1, lvl, exp: 0, got_lvl_reward: [1] } }
            })
        level(second.areaLevel)
        assert.throws(enter, { code: ErrorCode.KiboPreDuelNotSuccess })
        assert(!f.state().multiCampaign)
        level(1)
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        f.advance(11123)
        f.store.transact(f.session.id, 0, (s) => {
            const run = s.combat.npcDuel
            run.scores[2] = 0
            s.combat.npcDuel = sealArenaScoreOutcome(run, f.nowMs, run.scores, 'death')
        })
        const win = f.tick()
        observed.delete(second.id)
        assert.deepEqual(locked(win), observed)
        assert.equal(sync(win).records[0].id, 1002)
        f.call('MultiCampaignQuit')
        assert.deepEqual(locked(f.coldLogin()), observed)
        assert.throws(enter, { code: ErrorCode.KiboDuelAreaLvl })
        level(second.areaLevel)
        const preset = { ...f.state().kiboDuelGroups[0], slot: 1, index: 0, duel_id: second.id }
        const owned = f.state().pets.map((p) => p.guid)
        f.call('GMCommands', {
            cmds: [500001, 500024, 500037, 500064].map((id) => ({
                command: Buffer.from('give 5 ' + id + ' 1').toString('base64'),
            })),
        })
        const added = f.state().pets.filter((p) => !owned.includes(p.guid))
        preset.pet_guids = [...owned, ...added.map((p) => p.guid)].slice(0, 8).map((id) => ({ id, is_trial: false }))
        f.call('KiboDuelGroupChange', { type: 6, group: preset })
        f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 1 })
        enter()
        assert.equal(f.state().multiCampaign.duel_id, second.id)
    } finally {
        f.close()
    }
})
