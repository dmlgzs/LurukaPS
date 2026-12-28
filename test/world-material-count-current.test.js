import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'
import { recordWorldMaterialCollection } from '../src/world-material-count.js'

test('current material completion counts one object life, excludes stages and inventory, and retains claims through rollback, daily refresh and cold login', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-material-count-')),
        file = path.join(dir, 'private.sqlite'),
        name = 'world-material-count-current'
    let f = petModelFixture(name, file),
        hero
    const count = () => f.state().worldMaterialCollectionProgress?.count,
        sql = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        approach = (row) => {
            const [x, y, z] = row.position.split('|').map((v) => Math.round(Number(v) * 100))
            return f.call('StateUpdate', {
                move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
            })
        },
        request = (row, full) => ({
            objs: [
                { obj: { obj_id: row.id, complete: full, state_data: { step: 1, complete: true } }, interact_type: 0 },
            ],
        }),
        units = (frames) => {
            const entry = f.protocol.byName.get('CSProtoWorldObjInteract'),
                reply = f.protocol.decode(entry.rsp, frames.find((p) => p.id === entry.id).payload)
            return reply.objs[0].rewards.rewards.filter((r) => r.itemtype === 3).reduce((n, r) => n + r.itemnum, 0)
        }
    try {
        const goals = f.tables.get('achievement').filter((r) => /^12003#/.test(r.finishCondition)),
            goal = goals.find((r) => r.param === 100),
            row = f.tables
                .get('worldmap_100')
                .find((r) => r.spawnerId === 11000 && !r.appearCond && !r.statusReward && !r.isstory),
            ore = f.tables
                .get('worldmap_100')
                .find((r) => r.spawnerId === 10650 && !r.appearCond && !r.statusReward && !r.isstory),
            key = `100:${row.id}`
        assert.equal(goals.length, 3)
        assert(goals.every((r) => achievementCatalogue(f.tables).rules.get(r.id).supported))
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            // A declared99 earlier successful completions checkpoint, not a
            // replay of100 interactions or a reconstruction from current bags.
            s.worldMaterialCollectionProgress = { version: 1, count: 99, revision: 99 }
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1)
        hero = manager.groups.find((r) => r.id === manager.cur_group).control
        f.call('GMCommand', modelCommand('give', [3, 306000, 4]))
        assert.equal(count(), 99, 'a bag increase is not an object completion')
        approach(row)
        const stageUnits = units(f.call('WorldObjInteract', request(row, false)))
        assert(stageUnits > 0)
        assert.equal(count(), 99, 'intermediate material rewards are not another completed object')
        const before = f.state(),
            disk = sql(),
            encode = f.protocol.encode,
            syncType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === syncType) throw Error('material-count-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.call('WorldObjInteract', request(row, true)), /material-count-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const frames = f.call('WorldObjInteract', request(row, true)),
            finalUnits = units(frames)
        assert(finalUnits > 0 && stageUnits + finalUnits > 1)
        assert.equal(count(), 100, 'material quantity does not multiply successful object completions')
        assert.equal(f.state().worldObjects[key].claims.material_count_v1, true)
        assert(f.state().achievements.entries[goal.id].finishTime > 0)
        assert(
            frames.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id) <
                frames.findIndex((p) => p.id === f.protocol.byName.get('CSProtoWorldObjInteract').id),
        )
        assert.equal(units(f.call('WorldObjInteract', request(row, true))), 0)
        assert.equal(count(), 100)
        f.call('AchievementReward', { u32: goal.id })
        const terminal = structuredClone(f.state().achievements.entries[goal.id]),
            legacy = structuredClone(f.state())
        delete legacy.worldMaterialCollectionProgress
        legacy.achievements.entries[goal.id] = { value: 100, finishTime: 0, claimed: false }
        assert.deepEqual(
            achievementSnapshot(f.tables, legacy, 1800000000).achievements.find((r) => r.id === goal.id).count,
            [0],
        )
        assert.equal(legacy.worldMaterialCollectionProgress, undefined)
        f.store.close()
        f = petModelFixture(name, file)
        assert.equal(count(), 100)
        assert.deepEqual(f.state().achievements.entries[goal.id], terminal)
        const boundary = f.state().worldObjects[key].next_time
        assert(boundary > 1800000000)
        f.game.clock = () => boundary
        f.game.tick(f.session.id, f.session)
        assert.equal(count(), 100, 'resetting an object itself is not harvesting')
        assert.equal(f.state().worldObjects[key].complete, false)
        assert.equal(f.state().worldObjects[key].claims.material_count_v1, undefined)
        approach(row)
        assert(units(f.call('WorldObjInteract', request(row, true))) > 0)
        assert.equal(count(), 101, 'the next accepted object life can be harvested again')
        const story = structuredClone(f.state())
        assert.equal(
            recordWorldMaterialCollection(
                f.tables,
                story,
                { ...row, isstory: 1 },
                f.tables.find('world_spawner', row.spawnerId),
                true,
                {},
                [{ itemtype: 3, itemnum: 5 }],
            ),
            false,
        )
        assert.equal(story.worldMaterialCollectionProgress.count, 101)
        f.store.transact(f.session.id, 0, (s) => {
            s.worldMaterialCollectionProgress.version = 9
        })
        const unknown = structuredClone(f.state().worldMaterialCollectionProgress)
        approach(ore)
        assert(units(f.call('WorldObjInteract', request(ore, true))) > 0)
        assert.deepEqual(f.state().worldMaterialCollectionProgress, unknown)
        assert.deepEqual(f.state().achievements.entries[goal.id], terminal)
    } finally {
        f.store.close()
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
