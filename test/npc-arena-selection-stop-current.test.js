import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'

test('current first-pet selection is deployed and proven retired summon-stop reports cannot reopen a closed arena', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-selection-stop-')),
        file = path.join(dir, 'private.sqlite'),
        account = 'arena-selection-stop',
        duel = tables.find('kibo_duel', 505),
        trainer = tables.find('hero_interim', duel.trialRole)
    let store,
        game,
        session = {},
        seq = 1,
        nowMs = 1800000000000
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, {
                clock: () => Math.floor(nowMs / 1000),
                arenaClockMs: () => nowMs,
            })
        },
        call = (name, data = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, data) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        disk = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
    try {
        build()
        call('EnterGame', { open_id: account })
        // Scope this test to the current arena entry, not the prologue replay.
        store.transact(session.id, 0, (s) => {
            s.tasks = []
        })
        const formation = {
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
        call('MultiCampaignCreate', { dungeon_id: duel.dungeonId })
        call('MultiCampaignPlayerLoaded')
        call('MultiCampaignPlayerLoadFinish')
        assert.equal(state().multiCampaign.arena_status, 3)
        const selected = state().kiboDuelGroups[0].pet_guids[1].guid
        assert.notEqual(selected, state().kiboDuelFirstGuid)
        const picked = call('KiboDuelArenaSetFirstReq', { pet_guid: selected }),
            sync = protocol.byName.get('SCProtoKiboDuelArenaFirstInfoSync'),
            pickSync = picked.findIndex((p) => p.id === sync.id),
            pickAck = picked.findIndex((p) => p.id === 11812)
        assert(pickSync >= 0 && pickSync < pickAck)
        assert.equal(protocol.decode(sync.rsp, picked[pickSync].payload).pet_guid, selected)
        call('KiboDuelArenaFirstConfirmReq')
        assert.equal(state().multiCampaign.arena_status, 6)
        nowMs = Math.ceil(state().combat.npcDuel.intro_until * 1000)
        game.tickArena(session.id, session)
        assert.equal(state().multiCampaign.arena_status, 4)
        const run = state().combat.npcDuel,
            first = Object.values(run.actors).find((a) => a.camp === 1 && a.source_guid === selected),
            npc = run.enemy_attributes.hero_info.hero_guid
        assert(run.in_fight[first.uuid], 'actual selected pet is deployed after the real intro boundary')
        call('KiboDuelPlaySummonActionFinish', { uuid: npc })
        assert.equal(typeof state().combat.npcDuel.summon_actions[npc], 'number')
        const before = state(),
            sql = disk(),
            packet = game.packet
        game.packet = function (name, data, ...args) {
            if (name === 'CSProtoWorldMapSync') throw Error('arena-stop-exit-codec')
            return packet.call(this, name, data, ...args)
        }
        try {
            assert.throws(() => call('MultiCampaignQuit'), /arena-stop-exit-codec/)
        } finally {
            game.packet = packet
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        call('MultiCampaignQuit')
        assert.equal(state().combat?.npcDuel, undefined)
        const closed = state(),
            closedSql = disk()
        assert.doesNotThrow(
            () => call('KiboDuelPlaySummonActionFinish', { uuid: npc }),
            'current OnStop may arrive after the quit response removed its scene',
        )
        assert.deepEqual(state(), closed)
        assert.deepEqual(disk(), closedSql)
        assert.equal(state().retiredNpcArenaSummonTrainer.generation, run.generation)
        call('KiboDuelPlaySummonActionFinish', { uuid: npc })
        assert.deepEqual(state(), closed)
        assert.throws(() => call('KiboDuelPlaySummonActionFinish', { uuid: '99999' }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(state(), closed)
        store.close()
        store = null
        session = {}
        build()
        call('EnterGame', { open_id: account })
        const reloaded = state()
        call('KiboDuelPlaySummonActionFinish', { uuid: npc })
        assert.deepEqual(state(), reloaded)
        assert.equal(state().combat?.npcDuel, undefined)
    } finally {
        store?.close()
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
