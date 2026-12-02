import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, acceptTask } from '../src/tasks.js'
import { ensureStoryCampaignScene, storyCampaignConfig } from '../src/story-campaign.js'
import { recoverSupersededStoryCampaign } from '../src/story-campaign-source-recovery.js'
import { ErrorCode } from '../src/error-codes.js'

test('a superseded untasked stage checkpoint archives once and exits without lending old victories to the current task route', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        now = 1800000000,
        account = 'superseded-story-source',
        target = tables.position(tables.find('world_borthpos', 1001432)),
        config = storyCampaignConfig(tables, 201, 1)
    const row = store.login(account, (id, openId) => {
        const state = seedPlayer(tables, id, openId)
        // Portable, qualified historical-mode checkpoint; the real old-account
        // test remains in analysis evidence rather than copying personal data.
        delete state.starterProfile
        state.characterCustomized = true
        state.tasks = []
        state.taskRecords = tables
            .get('task')
            .filter((r) => r.type === 1 && r.id !== 106021)
            .map((r) => ({ task_id: r.id, count: 1, time: 1 }))
        const parent = acceptTask(new TaskGraphs(tables).get(106021), state, now, [4])
        parent.nodes[0].client_before = true
        Object.assign(state.world, tables.position(tables.find('world_borthpos', 620501)))
        state.storyCampaign = {
            dungeon_id: 10020,
            group_id: 201,
            difficulty: 1,
            instance_id: 1,
            scenes: [6203, 6204, 6205],
            map_id: 6205,
            completed_scenes: [6203, 6204],
            task_ids: [],
            status: 2,
            stage_conditions: false,
            stage_index: 3,
            start_time: now - 600,
            return_world: { ...target, pos: { ...target.pos, x: target.pos.x + 321 } },
        }
        // Populate a well-formed retained scene, then restore the obsolete
        // mode flag that the new source can no longer interpret.
        ensureStoryCampaignScene(tables, state, now)
        state.storyCampaign.stage_conditions = true
        return state
    })
    const game = new Game(protocol, store, tables, { clock: () => now }),
        original = structuredClone(store.load(row.id).state),
        originalSQL = store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(row.id)
    let session = {},
        seq = 1
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: entry.id,
            seq: seq++,
            payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
        })
    }
    const state = () => store.load(row.id).state,
        sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(row.id)
    try {
        const malformed = structuredClone(original)
        malformed.storyCampaign.return_world.angle = 'bad'
        const malformedBefore = structuredClone(malformed)
        assert.throws(
            () => recoverSupersededStoryCampaign({ tables, state: malformed, now }),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(malformed, malformedBefore)
        const missing = structuredClone(original)
        missing.storyCampaign.return_world.point_id = 0xffffffff
        const missingBefore = structuredClone(missing)
        assert.throws(
            () => recoverSupersededStoryCampaign({ tables, state: missing, now }),
            (e) => e.code === ErrorCode.NotFoundBirthPoint,
        )
        assert.deepEqual(missing, missingBefore)
        const encode = protocol.encode,
            loginSchema = protocol.byName.get('CSProtoEnterGame').rsp
        protocol.encode = function (name, ...args) {
            if (name === loginSchema) throw Error('recovered-story-login-encode')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => call('EnterGame', { open_id: account }), /recovered-story-login-encode/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), original)
        assert.deepEqual(sql(), originalSQL)
        session = {}
        call('EnterGame', { open_id: account })
        const entered = state(),
            archives = Object.values(entered.compatibilityDiagnostics.storyCampaignSources)
        assert.equal(archives.length, 1)
        assert.deepEqual(archives[0].snapshot.run, original.storyCampaign)
        assert.equal(archives[0].snapshot.world.map_id, 6205)
        assert.deepEqual(archives[0].snapshot.world.pos, original.world.pos)
        assert(archives[0].snapshot.combat)
        assert.equal(entered.storyCampaign, undefined)
        assert.equal(entered.world.map_id, target.map_id)
        assert.equal(entered.world.point_id, target.point_id)
        assert.deepEqual(entered.world.pos, target.pos)
        assert.equal(entered.world.mount, '0')
        assert.equal(entered.world.mount_status, 0)
        assert(!entered.taskRecords.some((r) => config.taskIds.includes(r.task_id)))
        assert(!entered.tasks.some((r) => config.taskIds.includes(r.task_id)))
        assert.deepEqual(
            JSON.parse(sql().state).compatibilityDiagnostics.storyCampaignSources,
            entered.compatibilityDiagnostics.storyCampaignSources,
        )
        call('WorldPointAck')
        call('CampaignCreate', { group_id: 201, difficulty: 1 })
        assert.deepEqual(state().storyCampaign.task_ids, [500025, 500026, 500027])
        assert.equal(state().storyCampaign.stage_conditions, false)
        assert.deepEqual(state().storyCampaign.completed_scenes, [])
        assert.equal(state().world.map_id, 6203)
        const enemies = Object.values(state().combat.entities).filter((e) => e.config_id)
        assert(enemies.length > 0 && enemies.every((e) => e.hp > 0 && e.alive_state === 0))
        session = {}
        call('EnterGame', { open_id: account })
        assert.equal(Object.keys(state().compatibilityDiagnostics.storyCampaignSources).length, 1)
        assert.equal(state().storyCampaign.stage_conditions, false)
        assert.deepEqual(state().storyCampaign.task_ids, config.taskIds)
    } finally {
        store.close()
    }
})
