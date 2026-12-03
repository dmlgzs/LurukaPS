import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { forkNpcArenaRuntime } from '../src/npc-kibo-service.js'
import { journeyModel } from '../src/journey.js'
import { duelTeachingProgressRule, duelTeachingProgressValue } from '../src/duel-teaching-progress.js'

test('current teaching11702/11703/9510 starts without10751 and fourth real settlement publishes graduation atomically', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duel-teaching-current-')),
        file = path.join(dir, 'runtime.sqlite'),
        cfg = configuration(),
        tables = new Tables(cfg.tables),
        p = new Protocol(cfg.base),
        account = 'duel-teaching-current',
        lessons = tables
            .get('train_task')
            .filter((r) => r.groupType === 3)
            .sort((a, b) => a.sortId - b.sortId)
    let store = new Store(file),
        now = 1800000000,
        sequence = 1,
        session = {},
        game = new Game(p, store, tables, { clock: () => now, arenaClockMs: () => now * 1000 })
    const call = (name, request = {}) => {
            const e = p.byName.get('CSProto' + name)
            assert(e, 'current active request ' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: sequence++,
                payload: e.req ? p.encode(e.req, request) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        value = () => duelTeachingProgressValue(tables, state(), [15070, lessons.length])
    try {
        assert.equal(lessons.length, 4)
        assert.equal(p.byName.has('CSProtoKiboDuelStart'), false, 'do not revive the retired10746 route')
        assert(journeyModel(tables).byTarget.get(5040401).supported)
        assert(!duelTeachingProgressRule(tables, [15070, 3]), 'ALL is the configured member count, not arbitrary wins')
        assert.equal(
            duelTeachingProgressValue(
                tables,
                { teachingRecords: [1, 2, 3, 4], kiboDuelRecords: { 506: { id: 506, success_time: '1790000000' } } },
                [15070, 4],
            ),
            0,
        )
        call('EnterGame', { open_id: account })
        const final = lessons.at(-1),
            duel = tables.find('kibo_duel', final.dungeonId)
        store.transact(session.id, 0, (s) => {
            s.tasks = []
            // Three genuinely retained successful-course records are an
            // explicit prerequisite checkpoint, not a replay of those lessons.
            for (const row of lessons.slice(0, -1))
                (s.kiboDuelRecords ??= {})[row.dungeonId] = { id: row.dungeonId, star: 0, success_time: '1790000000' }
        })
        call('ClientBehaviourRecord', { key: 1, args: [] })
        assert.equal(value(), 3)
        assert.equal(state().journey.targets[5040401].value, 3)
        const owned = structuredClone(state().pets),
            trainer = tables.find('hero_interim', duel.trialRole),
            formation = {
                slot: 98,
                duel_id: duel.id,
                index: 0,
                hero: String(trainer.heroId),
                pet_guids: duel.kiboList.split('|').map((id) => ({ id, is_trial: true })),
                hero_skills: duel.skillList
                    .split('|')
                    .map((id, i) => ({ skill_id: Number(id), skill_lv: 1, skill_slot: 701 + i, type: 1 })),
            }
        call('KiboDuelGroupChange', { type: 6, group: formation })
        call('SetKiboDuelCurGroup', { type: 6, cur_group: 98 })
        assert.equal(state().kiboDuelGroups[0], undefined, 'new UI did not issue the optional10751 projection query')
        assert.equal(state().kiboDuelTrialProfiles, undefined)
        call('MultiCampaignCreate', { dungeon_id: duel.dungeonId })
        assert.equal(state().multiCampaign.duel_id, duel.id)
        assert.equal(state().kiboDuelGroups[0].duel_id, duel.id)
        assert.equal(Object.keys(state().kiboDuelTrialProfiles).length, 8)
        assert.deepEqual(state().pets, owned, 'temporary lesson profiles are not owned pet grants')
        assert.equal(value(), 3, 'entry alone is not graduation')
        call('MultiCampaignPlayerLoaded')
        call('MultiCampaignPlayerLoadFinish')
        call('KiboDuelArenaFirstConfirmReq')
        assert.equal(state().multiCampaign.arena_status, 6)
        now = Math.ceil(state().combat.npcDuel.intro_until)
        game.tickArena(session.id, session)
        assert.equal(state().multiCampaign.arena_status, 4)
        assert.equal(value(), 3)
        // Only the terminal battle checkpoint is isolated. The configured
        // entry, roster, loading, first pet and intro used current requests.
        store.transact(
            session.id,
            0,
            (s) => {
                s.combat.npcDuel = { ...s.combat.npcDuel, scores: { 1: 1000, 2: 875 } }
            },
            { defer: true, fork: forkNpcArenaRuntime },
        )
        now = Math.ceil(state().combat.npcDuel.end_at)
        const pending = store.pending.get(session.id),
            borrowed = structuredClone(pending.state),
            before = state(),
            saved = sql(),
            encode = p.encode
        p.encode = function (type, data) {
            if (type === p.byId.get(11880).rsp) throw Error('duel-teaching-journey-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => game.tickArena(session.id, session), /duel-teaching-journey-codec/)
        } finally {
            p.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), saved)
        assert.strictEqual(store.pending.get(session.id), pending)
        assert.deepEqual(
            pending.state,
            borrowed,
            'a failed graduation packet does not change borrowed course/journey records',
        )
        const packets = game.tickArena(session.id, session),
            sync = packets.find((r) => r.id === 11880)
        assert(sync)
        assert.equal(
            p.decode(p.byId.get(11880).rsp, sync.payload).journey_target.find((r) => r.target_id === 5040401)
                .target_progress[0].condition_val,
            4,
        )
        assert.equal(state().combat.npcDuel.result.result, 1)
        assert.equal(value(), 4)
        assert(state().journey.targets[5040401].complete)
        assert.equal(
            duelTeachingProgressValue(
                tables,
                { teachingRecords: [final.taskid, final.taskid], kiboDuelRecords: state().kiboDuelRecords },
                [15070, 4],
            ),
            4,
            'explicit and duel facts do not count one member twice',
        )
        assert.equal(JSON.parse(sql().state).journey.targets[5040401].complete, true)
        const completed = structuredClone(state().journey.targets[5040401])
        game.tickArena(session.id, session)
        assert.deepEqual(state().journey.targets[5040401], completed)
        call('MultiCampaignQuit')
        store.close()
        store = new Store(file)
        game = new Game(p, store, tables, { clock: () => now, arenaClockMs: () => now * 1000 })
        session = {}
        call('EnterGame', { open_id: account })
        assert.equal(value(), 4)
        assert(state().journey.targets[5040401].complete)
    } finally {
        store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
