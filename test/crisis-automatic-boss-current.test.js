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
import { getEntrustCatalog } from '../src/entrust.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'

test('current no-marker crisis advances from real second-wave deaths into configured transport and story atomically', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisis-automatic-current-')),
        file = path.join(dir, 'runtime.sqlite'),
        cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        name = 'crisis-automatic-current',
        previousLog = process.env.LURUKAPS_REWARD_SOURCE_LOG
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'reward-source.jsonl')
    let store = new Store(file),
        nowMs = 1800000000000,
        sequence = 1,
        session = {},
        game = new Game(protocol, store, tables, { clock: () => Math.floor(nowMs / 1000), rng: () => 0 })
    const call = (name, data = {}) => {
            const p = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: p.id,
                seq: sequence++,
                payload: p.req ? protocol.encode(p.req, data) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        run = () => state().entrust.run,
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        kill = (objectId) => {
            const s = state(),
                hero = s.player.heros_info.heros.find((h) => h.type === 1 && !h.trail),
                enemies = Object.values(s.combat.entities).filter((e) => e.object_id === objectId && e.hp > 0)
            assert(enemies.length > 0)
            nowMs += 1000
            return call('BattleInfoReduce', {
                base_time: String(nowMs),
                uint64_dic: [hero.guid, ...enemies.map((e) => e.uuid)],
                battle_info: enemies.map((e, i) => ({
                    hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -e.hp },
                })),
            })
        }
    try {
        call('EnterGame', { open_id: name })
        store.transact(session.id, 0, (s) => {
            s.player.basic_info.lv = 60
        })
        const catalog = getEntrustCatalog(tables),
            route = catalog.get(10301, 'crisis'),
            plan = crisisBlueprintPlan(tables, route.scene, route.crisis),
            [marker, wave1, wave2] = plan.stages
        assert.equal(plan.story.transition, 'automatic-after-two-waves')
        assert.equal(plan.story.trigger_id, undefined, 'no synthetic interaction object')
        assert.deepEqual(
            plan.stages.map((s) => s.type),
            [13, 50, 50, 50, 33],
        )
        call('MultiCampaignCreate', { dungeon_id: route.crisis.dungeonId, scene_type: 12 })
        call('MultiCampaignPlayerLoadFinish')
        const xyz = marker.row.position.split('|').map(Number)
        store.transact(session.id, 0, (s) => {
            // Entrance-only position checkpoint, not a fabricated wave completion.
            s.world.pos = { x: Math.round(xyz[0] * 100), y: Math.round(xyz[1] * 100), z: Math.round(xyz[2] * 100) }
        })
        call('WorldObjInteract', {
            objs: [{ obj: { obj_id: marker.row.id, complete: true, state_data: { step: 0 } }, interact_type: 2 }],
        })
        const began = run().battle_start_time
        assert(began)
        const first = kill(wave1.row.id)
        assert(!first.some((p) => p.id === 11270))
        assert.equal(run().stage_index, wave2.index)
        assert.equal(run().materialStory, undefined)
        // Encoding the new notification fails after combat has prepared transport.
        // The shared pending draft and SQL must both retain the live second wave.
        store.transact(session.id, Math.floor(nowMs / 1000), () => {}, { defer: true, fork: (s) => ({ ...s }) })
        const pending = store.pending.get(session.id),
            borrowed = structuredClone(pending.state),
            before = state(),
            saved = sql(),
            encode = protocol.encode
        protocol.encode = function (type, data) {
            if (type === protocol.byId.get(11270).rsp) throw Error('automatic-crisis-story-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => kill(wave2.row.id), /automatic-crisis-story-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), saved)
        assert.strictEqual(store.pending.get(session.id), pending)
        assert.deepEqual(pending.state, borrowed)
        const started = kill(wave2.row.id)
        assert.equal(started.filter((p) => p.id === 11270).length, 1)
        assert.equal(run().materialStory.phase, 'playing')
        assert.equal(run().stage_index, plan.story.boss_index)
        assert.equal(run().battle_start_time, began)
        assert.deepEqual(state().world.pos, tables.position(tables.find('world_borthpos', plan.story.point_id)).pos)
        const bossHp = Object.values(state().combat.entities)
            .filter((e) => e.object_id === plan.story.boss_id)
            .map((e) => e.hp)
        assert(bossHp.length && bossHp.every((hp) => hp > 0))
        kill(plan.story.boss_id)
        assert.deepEqual(
            Object.values(state().combat.entities)
                .filter((e) => e.object_id === plan.story.boss_id)
                .map((e) => e.hp),
            bossHp,
        )
        store.close()
        store = new Store(file)
        game = new Game(protocol, store, tables, { clock: () => Math.floor(nowMs / 1000), rng: () => 0 })
        session = {}
        const login = call('EnterGame', { open_id: name })
        assert(!login.some((p) => p.id === 11270), 'replay waits for the client scene-load acknowledgement')
        assert.equal(state().world.map_id, run().map_id, 'cold entry preserves the active crisis scene')
        const restored = call('MultiCampaignPlayerLoadFinish')
        assert.equal(restored.filter((p) => p.id === 11270).length, 1)
        assert.equal(run().materialStory.phase, 'playing')
        assert.equal(run().battle_start_time, began)
        call('PlayerStoryStop', { story_id: plan.story.story_id, op: 1 })
        assert.equal(run().materialStory.phase, 'done')
        const finished = kill(plan.story.boss_id)
        assert(!finished.some((p) => p.id === 11270))
        assert(run().battle_complete)
        assert.equal(run().stage_index, plan.stages.at(-1).index)
        const victory = structuredClone(state().crisisDungeons.victories[String(run().instance_id)])
        assert.equal(route.crisis.difficulty, 3)
        assert.equal(route.crisis.difftype, 1, 'the selected route distinguishes difficulty from entrust type')
        assert.equal(victory.difficulty, route.crisis.difficulty)
        assert.equal(victory.entrust_type, route.crisis.difftype)
        store.close()
        store = new Store(file)
        game = new Game(protocol, store, tables, { clock: () => Math.floor(nowMs / 1000), rng: () => 0 })
        session = {}
        call('EnterGame', { open_id: name })
        assert.deepEqual(state().crisisDungeons.victories[String(victory.instance_id)], victory)
        const plans = tables.get('dungeon_crisiscrusade').map((r) => {
            const route = catalog.get(r.id, 'crisis')
            return crisisBlueprintPlan(tables, route.scene, route.crisis)
        })
        assert.equal(plans.filter((p) => p.story.transition === 'automatic-after-two-waves').length, 28)
        assert.equal(plans.filter((p) => p.story.transition === 'interaction').length, 18)
        // This is a structural catalogue check, not 46 played dungeon runs.
    } finally {
        store.close()
        if (previousLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousLog
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
