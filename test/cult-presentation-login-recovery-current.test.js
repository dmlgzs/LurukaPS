import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { recoverOrphanCultPresentation } from '../src/cult-presentation-recovery.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

test('cold login recovers an orphan cultivation showcase to its recorded entrance while preserving the run and rolling back failed packets', () => {
    const f = petModelFixture('cult-presentation-login-recovery'),
        state = () => f.state(),
        encode = f.protocol.encode,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.player.basic_info.lv = 20
            for (const task_id of [102025, 404002])
                if (!s.taskRecords.some((row) => row.task_id === task_id)) s.taskRecords.push({ task_id, count: 1 })
            f.game.systemUnlocks.prepare(s)
        })
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        const config = f.game.activities.growup.config(60001),
            origin = f.tables.position(f.tables.find('world_borthpos', 10045)),
            point = f.tables.get('world_borthpos').find((row) => row.cityId === config.sceneID && row.mainPoint === 1)
        assert(point)
        f.store.transact(f.session.id, 0, (s) => {
            // Lost client presentation context checkpoint matching UID17, not
            // a replay or assertion about the normal scenario-page entry flow.
            s.worldHistory = [{ ...origin, pos: { ...origin.pos } }]
            Object.assign(s.world, f.tables.position(point))
            s.player.group_mgrs = s.player.group_mgrs.filter((row) => row.type !== 8)
        })
        const before = state(),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            run = structuredClone(before.activities[60001].growup),
            schema = f.protocol.byName.get('CSProtoWorldMapSync').rsp,
            entrySchema = f.protocol.byName.get('CSProtoEnterGame').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === entrySchema) {
                intercepted = true
                throw Error('cult-recovery-login-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('EnterGame', { open_id: f.name }, {}), /cult-recovery-login-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const entered = {}
        f.call('EnterGame', { open_id: f.name }, entered)
        const frames = f.call('EnterWorldMap', {}, entered),
            map = f.protocol.decode(
                schema,
                frames.find((packet) => packet.id === f.protocol.byName.get('CSProtoWorldMapSync').id).payload,
            )
        assert.equal(map.map_id, origin.map_id)
        assert.equal(state().world.map_id, origin.map_id)
        assert.equal(state().world.point_id, origin.point_id)
        assert.deepEqual(state().world.pos, origin.pos)
        for (const key of [
            'guid',
            'cur_starting_id',
            'cur_stage',
            'cur_growup_stage',
            'cur_cost_expedition_count',
            'growup_train_attr',
            'evt_records',
            'assist_chars',
        ])
            assert.deepEqual(state().activities[60001].growup[key], run[key], key)
        assert.equal(state().cultPresentationLoginRecovery.from.map_id, config.sceneID)
        assert.equal(JSON.parse(sql().state).world.map_id, origin.map_id)
        const current = state(),
            trial = structuredClone(before)
        trial.cultTrial = { map_id: config.sceneID }
        assert.equal(
            recoverOrphanCultPresentation(f.tables, trial),
            false,
            'an actual cultivation battle instance uses its own recovery',
        )
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(state().world.pos, current.world.pos)
        assert.deepEqual(state().cultPresentationLoginRecovery, current.cultPresentationLoginRecovery)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
