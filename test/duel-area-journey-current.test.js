import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { forkNpcArenaRuntime } from '../src/npc-kibo-service.js'
import { sealArenaScoreOutcome } from '../src/npc-kibo-outcome-time.js'

test('current NPC victory reaches area3 and syncs only the matching journey threshold with shallow-pending rollback and persistence', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    let now = 1800000000,
        seq = 1
    const session = {},
        game = new Game(protocol, store, tables, { clock: () => now, arenaClockMs: () => now * 1000 })
    const state = () => store.load(session.id).state
    const sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
    const call = (name, request = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
        })
    }
    const duel = tables.find('kibo_duel', 1001),
        curve = tables.get('kibo_duel_area_level').find((r) => r.areaType === 1 && r.level === 2)
    try {
        call('EnterGame', { open_id: 'duel-area-journey-current' })
        // Two ordinary owned pets complete the real NPC's six trial slots.
        call('GMCommands', {
            cmds: [500026, 500820].map((id) => ({ command: Buffer.from(`give 5 ${id} 1`).toString('base64') })),
        })
        store.transact(session.id, 0, (s) => {
            s.kiboDuelAreas = { 1: { id: 1, lvl: 2, exp: curve.exp - 30, got_lvl_reward: [1] } }
        })
        call('KiboDuelGetGroup', { u32: duel.id })
        assert.equal(state().journey.targets[5040402].value, 2)
        assert.equal(state().journey.targets[5040402].complete, false)
        const group = structuredClone(state().kiboDuelGroups[0]),
            used = new Set(group.pet_guids.filter((p) => !p.is_trial).map((p) => p.id)),
            available = state().pets.filter((p) => !used.has(p.guid))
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
        now++
        game.tickArena(session.id, session)
        assert(store.pending.has(session.id))
        now++
        store.transact(
            session.id,
            0,
            (s) => {
                // A trusted near-terminal checkpoint after actual NPC admission;
                // this test does not replay a full battle or grant victory by GM.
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
            oldBorrowed = structuredClone(borrowed),
            before = state(),
            oldSql = sql(),
            encode = protocol.encode
        let injected = false
        protocol.encode = function (name, data) {
            if (
                name === protocol.byName.get('SCProtoJourneySync').rsp &&
                data.journey_target?.some(
                    (t) => t.target_id === 5040402 && t.target_progress?.some((p) => p.condition_val === 3),
                )
            ) {
                injected = true
                throw Error('duel-area-journey-codec')
            }
            return encode.call(this, name, data)
        }
        try {
            assert.throws(() => game.tickArena(session.id, session), /duel-area-journey-codec/)
        } finally {
            protocol.encode = encode
        }
        assert(injected)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), oldSql)
        assert.equal(store.pending.get(session.id).state, borrowed)
        assert.deepEqual(borrowed, oldBorrowed)
        const packets = game.tickArena(session.id, session)
        assert.equal(state().kiboDuelAreas[1].lvl, 3)
        assert.equal(state().kiboDuelAreas[1].exp, 0)
        assert.equal(state().journey.targets[5040402].value, 3)
        assert.equal(state().journey.targets[5040402].complete, true)
        assert.equal(state().journey.targets[5040403].complete, false)
        assert.equal(state().journey.targets[5040406].value, 1)
        assert.equal(state().journey.targets[5040406].complete, false)
        const levelPacket = packets.findIndex((p) => p.id === protocol.byName.get('CSProtoKiboDuelGroupInfoSync').id)
        const journeyPacket = packets.findIndex((p) => p.id === protocol.byName.get('SCProtoJourneySync').id)
        assert(levelPacket >= 0 && journeyPacket > levelPacket)
        const wire = protocol.decode(protocol.byName.get('SCProtoJourneySync').rsp, packets[journeyPacket].payload)
        assert.equal(wire.journey_target.find((t) => t.target_id === 5040402).target_progress[0].condition_val, 3)
        assert.deepEqual(borrowed, oldBorrowed)
        const revision = state().journey.targetRevision
        now++
        game.tickArena(session.id, session)
        assert.equal(
            state().journey.targetRevision,
            revision,
            'repeat result tick does not complete another level target',
        )
        store.flushPending()
        const saved = JSON.parse(sql().state)
        assert.equal(saved.kiboDuelAreas[1].lvl, 3)
        assert.equal(saved.journey.targets[5040402].complete, true)
        assert.equal(saved.journey.targets[5040406].complete, false)
    } finally {
        store.close()
    }
})
