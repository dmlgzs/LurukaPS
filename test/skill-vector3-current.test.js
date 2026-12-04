import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-vector3-current-'))
process.env.LURUKAPS_DIAGNOSTICS_FILE = path.join(artifacts, 'diagnostics.jsonl')
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(artifacts, 'reward-source.jsonl')
process.env.LURUKAPS_WEEKLY_STORY_TRACE_DIR = path.join(artifacts, 'traces')
const { createWeeklyStoryFixture } = await import('./weekly-story-current-fixture.js')
const { ErrorCode } = await import('../src/error-codes.js')
const { skillPositionSnapshot } = await import('../src/skill-position-state.js')
const { combatEnemyRoot } = await import('../src/combat-enemy-lifecycle.js')

test('current11246 weekly301 owner records named poses without movement and routes11247 with atomic ACK', () => {
    const f = createWeeklyStoryFixture('current-skill-vector3-301', { pastTaskIds: [106022] })
    try {
        f.enter(301)
        f.positionForTrigger()
        f.assertBossPublishedBeforeStory(f.trigger())
        f.call('PlayerStoryStop', { story_id: f.plan().story_id, op: 1 })
        const boss = f.boss()
        assert.equal(boss.length, 1)
        assert.equal(boss[0].config_id, 400075)
        const id = boss[0].uuid,
            hp = structuredClone(f.hp()),
            worldPos = structuredClone(f.state().world.pos)
        const value = {
            tar_id: id,
            skill_move_points: [{ index: 'M', pos: { x: 9510, y: 10241, z: 64810 }, dir: { y: 19378 } }],
        }
        const before = structuredClone(f.state()),
            sql = f.rawSQL(),
            borrowed = f.store.pending.get(f.session().id),
            borrowedCopy = structuredClone(borrowed),
            encode = f.protocol.encode
        f.protocol.encode = function (name, ...args) {
            if (name === f.protocol.byId.get(11247).rsp) throw Error('position-sync-codec')
            return encode.call(this, name, ...args)
        }
        assert.throws(() => f.call('ReportSKillVector3', value), /position-sync-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.rawSQL(), sql)
        assert.deepEqual(borrowed, borrowedCopy)
        f.protocol.encode = encode
        const beforeSuccessSQL = f.rawSQL()
        const packets = f.call('ReportSKillVector3', value)
        assert.deepEqual(f.rawSQL(), beforeSuccessSQL, 'live position reports defer SQL')
        assert(!packets.some((p) => p.id === 5008), 'position telemetry does not send full player data')
        const sync = packets.find((p) => p.id === 11247),
            ack = packets.find((p) => p.id === 11246)
        assert(sync && ack)
        assert.equal(ack.payload.length, 0)
        assert.deepEqual(sync.audience, { kind: 'map', map: 6375, sender: f.session().id })
        const data = f.protocol.decode(f.protocol.byId.get(11247).rsp, sync.payload)
        assert.deepEqual(data, { unit_id: id, skill_move_points: value.skill_move_points })
        assert.deepEqual(f.state().world.skillPositionRecords.actors[id].M, value.skill_move_points[0])
        assert.deepEqual(f.hp(), hp)
        assert.deepEqual(f.state().world.pos, worldPos)
        // Current11247 writes these named records; numeric conversion stays in the client.
        f.call('ReportSKillVector3', {
            ...value,
            skill_move_points: [{ ...value.skill_move_points[0], pos: { x: 9610 } }],
        })
        assert.deepEqual(Object.keys(f.state().world.skillPositionRecords.actors[id]), ['M'])
        assert.deepEqual(f.state().world.skillPositionRecords.actors[id].M.pos, { x: 9610 })
        const saved = structuredClone(f.state()),
            savedSql = f.rawSQL()
        assert.throws(
            () => f.call('ReportSKillVector3', { ...value, tar_id: '1' }),
            (e) => e.code === ErrorCode.InvalidTarget,
        )
        assert.deepEqual(f.state(), saved)
        assert.deepEqual(f.rawSQL(), savedSql)
        assert.throws(
            () => f.call('ReportSKillVector3', { ...value, clear: true }),
            (e) => e.code === ErrorCode.FunctionClosed,
        )
        assert.deepEqual(f.state(), saved)
        f.store.flushPending()
        const disk = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session().id).state,
        )
        assert.deepEqual(disk.world.skillPositionRecords, saved.world.skillPositionRecords)
        f.call('TryDeleteWorldObj', { u64s: [id] })
        const beforeRebuild = structuredClone(f.state()),
            beforeRebuildSQL = f.rawSQL(),
            appear = f.protocol.byName.get('SCProtoObjAppearNtf')
        f.protocol.encode = function (name, ...args) {
            if (name === appear.rsp) throw Error('position-snapshot-codec')
            return encode.call(this, name, ...args)
        }
        assert.throws(() => f.call('TryCreateWorldObj', { objs: [id] }), /position-snapshot-codec/)
        assert.deepEqual(f.state(), beforeRebuild)
        assert.deepEqual(f.rawSQL(), beforeRebuildSQL)
        f.protocol.encode = encode
        const rebuilt = f.call('TryCreateWorldObj', { objs: [id] }),
            appearance = f.protocol.decode(appear.rsp, rebuilt.find((p) => p.id === appear.id).payload),
            snapshot = appearance.obj.obj_data.find((r) => r.cli_battle_data?.unit_id === id).cli_battle_data
        assert.deepEqual(snapshot.skill_points, [saved.world.skillPositionRecords.actors[id].M])
        assert.deepEqual(f.hp(), hp)
        assert.deepEqual(f.state().world.pos, worldPos)
        assert.deepEqual(f.state().combat.enemyActivations, saved.combat.enemyActivations)
        const context = { state: f.state(), combatSessionId: f.session().token },
            nextLife = structuredClone(context.state),
            legacy = structuredClone(context.state)
        nextLife.combat.enemyActivations[combatEnemyRoot(id)].generation++
        assert.deepEqual(
            skillPositionSnapshot({ ...context, state: nextLife }, id),
            [],
            'old-life poses cannot enter a new generation',
        )
        assert.deepEqual(
            skillPositionSnapshot({ ...context, combatSessionId: 'another-connection' }, id),
            [],
            'old connection poses cannot be replayed after login',
        )
        delete legacy.world.skillPositionRecords.actorScopes
        assert.deepEqual(
            skillPositionSnapshot({ ...context, state: legacy }, id),
            [],
            'unknown legacy lifetime is not inferred from a UUID',
        )
        f.call('MultiCampaignQuit')
        assert.equal(f.state().world.skillPositionRecords, undefined)
    } finally {
        f.close()
    }
})
