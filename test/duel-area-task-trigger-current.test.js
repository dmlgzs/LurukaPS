import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { forkNpcArenaRuntime } from '../src/npc-kibo-service.js'
import { sealArenaScoreOutcome } from '../src/npc-kibo-outcome-time.js'
import { duelAreaLevel } from '../src/kibo-duel-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('actual NPC settlement advances authoritative area level and enters only its configured task with atomic shallow-tick sync', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base)
    const store = new Store(':memory:')
    let now = 1800000000,
        seq = 1,
        session = {}
    const game = new Game(protocol, store, tables, { clock: () => now, arenaClockMs: () => now * 1000 })
    const state = () => store.load(session.id).state
    const call = (name, request = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
        })
    }
    const sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
    const target = Number(tables.get('task_trigger').find((r) => r.triggerCondition === '12100#1#3').taskId)
    const duel = tables.find('kibo_duel', 1001)
    const currentLevel = tables.get('kibo_duel_area_level').find((r) => r.areaType === 1 && r.level === 2)
    const areaCurrency = tables.get('kibo_duel_area_type').find((r) => r.Id === 1).currencyId
    const bonus = duel.firstLoot
        .split('|')
        .map((r) => r.split('#').map(Number))
        .find(([kind, id]) => kind === 10 && id === areaCurrency)[2]
    assert.equal(duel.areaLevel, 1, 'chosen actual NPC is admitted at level2')
    assert.equal(currentLevel.taskId, 0, 'level2 to3 has no challenge-task gate')
    assert.equal(bonus, 30)
    assert.equal(duelAreaLevel(tables, {}, 1), 1)
    for (const record of [{ id: 1, lvl: '3' }, { id: 1, lvl: 999 }, { id: 1 }, { id: 2, lvl: 3 }, null]) {
        const invalid = { kiboDuelAreas: { 1: record } },
            original = structuredClone(invalid)
        assert.throws(
            () => duelAreaLevel(tables, invalid, 1),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(invalid, original)
    }
    try {
        call('EnterGame', { open_id: 'area-trigger-current-settlement' })
        // Only two owned slots are needed beside this NPC's six configured
        // trials; no all-pet grant or invented area XP transaction.
        call('GMCommands', {
            cmds: [500026, 500820].map((id) => ({ command: Buffer.from(`give 5 ${id} 1`).toString('base64') })),
        })
        store.transact(session.id, 0, (s) => {
            // Legitimate near-threshold saved progression checkpoint. The
            // actual NPC first-clear producer supplies the final30 points.
            s.kiboDuelAreas = { 1: { id: 1, lvl: 2, exp: currentLevel.exp - bonus, got_lvl_reward: [1] } }
        })
        call('KiboDuelGetGroup', { u32: duel.id })
        assert(!state().tasks.some((t) => t.task_id === target))
        const group = structuredClone(state().kiboDuelGroups[0]),
            used = new Set(group.pet_guids.filter((p) => !p.is_trial).map((p) => p.id))
        const available = state().pets.filter((p) => !used.has(p.guid))
        for (const entry of group.pet_guids)
            if (entry.id === '0') {
                entry.id = available.shift().guid
                entry.is_trial = false
            }
        call('KiboDuelGroupChange', { type: 6, group })
        call('MultiCampaignCreate', { dungeon_id: duel.dungeonId })
        call('StartDungeonClientOk')
        call('MultiCampaignPlayerLoadFinish')
        call('KiboDuelArenaFirstConfirmReq')
        now = state().combat.npcDuel.intro_until
        game.tickArena(session.id, session)
        assert.equal(state().multiCampaign.arena_status, 4)
        now += 1
        game.tickArena(session.id, session)
        assert(store.pending.has(session.id), 'ordinary arena tick creates a borrowed pending base')
        now += 1
        store.transact(
            session.id,
            0,
            (s) => {
                // Trusted near-terminal authoritative HP/score checkpoint after
                // real current NPC entry, not a simulated full battle chapter.
                let run = structuredClone(s.combat.npcDuel)
                for (const actor of Object.values(run.actors))
                    if (actor.camp === 2) {
                        actor.hp = 0
                        delete run.in_fight[actor.uuid]
                    }
                run.scores[2] = 0
                run = sealArenaScoreOutcome(run, now * 1000, run.scores, 'death')
                s.combat.npcDuel = run
            },
            { defer: true, fork: forkNpcArenaRuntime },
        )
        const borrowed = store.pending.get(session.id).state,
            beforeBorrowed = structuredClone(borrowed),
            before = state(),
            beforeSql = sql()
        const encode = protocol.encode
        let injected = false
        protocol.encode = function (name, data) {
            if (name === protocol.byName.get('CSProtoTaskSync').rsp && data.new_task_ids?.includes(target)) {
                injected = true
                throw Error('area-trigger-sync-failure')
            }
            return encode.call(this, name, data)
        }
        let failed = false
        try {
            game.tickArena(session.id, session)
        } catch (error) {
            assert.match(error.message, /area-trigger-sync-failure/)
            failed = true
        } finally {
            protocol.encode = encode
        }
        if (injected) {
            assert(failed)
            assert.deepEqual(state(), before)
            assert.deepEqual(sql(), beforeSql)
            assert.equal(store.pending.get(session.id).state, borrowed)
            assert.deepEqual(
                borrowed,
                beforeBorrowed,
                'task/epoch/witness ownership cannot leak from the failed shallow tick',
            )
        }
        const packets = game.tickArena(session.id, session)
        assert(
            state().tasks.some((t) => t.task_id === target),
            'authoritative level3 did not trigger current task',
        )
        assert(injected)
        assert.equal(state().kiboDuelAreas[1].lvl, 3)
        assert.equal(state().kiboDuelAreas[1].exp, 0)
        assert.equal(state().player.attr_infos.attrs.find((r) => r.attr_id === areaCurrency).attr_val, '0')
        assert(state().kiboDuelRecords[duel.id].success_time)
        assert.equal(
            state().journey.observedSources.pet,
            state().petRevision,
            'current manual observes settled pet experience even on shallow NPC ticks',
        )
        assert.deepEqual(borrowed, beforeBorrowed, 'successful finalization also leaves its borrowed base private')
        const progressId = protocol.byName.get('CSProtoKiboDuelGroupInfoSync').id
        const progressIndex = packets.findIndex((p) => p.id === progressId)
        const progress = protocol.decode(
            protocol.byName.get('CSProtoKiboDuelGroupInfoSync').rsp,
            packets[progressIndex].payload,
        )
        assert.equal(progress.area_infos.find((a) => a.id === 1).lvl, 3)
        assert.equal(progress.area_infos.find((a) => a.id === 2).lvl, 1)
        const notifications = packets
            .filter((p) => p.id === protocol.byName.get('CSProtoTaskSync').id)
            .map((p) => ({ p, v: protocol.decode('SCTaskSync', p.payload) }))
        const fresh = notifications.filter(({ v }) => v.new_task_ids.includes(target))
        assert.equal(fresh.length, 1)
        assert.deepEqual(fresh[0].v.new_task_ids, [target])
        assert(fresh[0].v.tasks.find((t) => t.task_id === target).nodes.length > 0)
        assert(progressIndex < packets.indexOf(fresh[0].p), 'level sync is consumed before its new-task notification')
        assert(!state().tasks.some((t) => t.task_id === 400107), 'area2 cannot borrow the cached level of area1')
        const arenaMap = state().world.map_id
        assert.equal(
            Number(tables.get('game').find((r) => r.title === 'KIBO_DUEL_ARENA_MODE_SETTLEMENT_TIME').value),
            0,
        )
        now += 1
        game.tickArena(session.id, session)
        assert.equal(
            state().multiCampaign.arena_status,
            7,
            'zero server wait enters the current EXIT/result presentation stage',
        )
        assert.equal(
            state().world.map_id,
            arenaMap,
            'EXIT stage does not execute the UI quit action or leave the arena',
        )
        assert.equal(state().multiCampaign.duel_id, duel.id)
        const epoch = state().taskEpochs[target],
            xp = structuredClone(state().kiboDuelAreas)
        now += 1
        game.tickArena(session.id, session)
        assert.deepEqual(state().kiboDuelAreas, xp)
        assert.equal(state().tasks.filter((t) => t.task_id === target).length, 1)
        assert.equal(state().taskEpochs[target], epoch)
        store.flushPending()
        assert(JSON.parse(sql().state).tasks.some((t) => t.task_id === target))
        session = {}
        call('EnterGame', { open_id: 'area-trigger-current-settlement', reconnect: true })
        assert.equal(state().kiboDuelAreas[1].lvl, 3)
        assert.equal(state().taskEpochs[target], epoch)
        assert.equal(state().tasks.filter((t) => t.task_id === target).length, 1)
    } finally {
        store.close()
    }
})
