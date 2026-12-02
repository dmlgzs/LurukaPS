import test from 'node:test'
import assert from 'node:assert/strict'
import { noviceDuelFixture } from './novice-duel-victory-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { creditDuelAreaExperience, reconcileDuelAreaLevels } from '../src/kibo-duel-area-levels.js'
import { ErrorCode } from '../src/error-codes.js'

test('current area XP waits at the current-row task gate and a real TaskFinish releases only banked XP before snapshots', () => {
    const name = 'duel-area-level-gate-current',
        f = noviceDuelFixture(name),
        { tables } = f,
        graph = new TaskGraphs(tables).get(400102),
        area = () => f.state().kiboDuelAreas[1],
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        mirror = (state) => state.player.attr_infos.attrs.find((row) => row.attr_id === 501)?.attr_val,
        edit = (fn) => f.store.transact(f.session.id, 0, fn)
    try {
        const rows = tables.get('kibo_duel_area_level')
        assert.equal(rows.find((row) => row.areaType === 1 && row.level === 2).taskId, 0)
        assert.equal(rows.find((row) => row.areaType === 1 && row.level === 3).taskId, 400102)
        assert.equal(rows.find((row) => row.areaType === 1 && row.level === 3).exp, 150)
        const configs = tables
            .get('pet')
            .filter((row) => tables.find('template_value', row.id) && tables.find('unit', row.unitId))
            .slice(0, 8)
        assert.equal(configs.length, 8)
        f.call('GMCommands', {
            cmds: configs.map((row) => ({ command: Buffer.from(`give 5 ${row.id} 1`).toString('base64') })),
        })
        edit((s) => {
            // Trusted prior progress close to the actual cur3 ->4 gate, not
            // a replay of the earlier region levels or tutorial chapter.
            s.tasks = []
            s.taskRecords = tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            s.characterCustomized = true
            s.kiboDuelAreas = { 1: { id: 1, lvl: 3, exp: 149, got_lvl_reward: [1] } }
            s.player.attr_infos.attrs = [
                ...s.player.attr_infos.attrs.filter((row) => row.attr_id !== 501),
                { attr_id: 501, attr_val: '149' },
            ]
        })
        assert(tables.find('kibo_duel', 1001).firstLoot.includes('10#501#30'))
        f.enter(1001)
        const won = f.win()
        assert.equal(f.state().combat.npcDuel.result.result, 1)
        assert.equal(area().lvl, 3)
        assert.equal(area().exp, 179)
        assert.equal(mirror(f.state()), '179')
        assert.equal(
            won.find((packet) => packet.id === 10740).data.use_slot,
            f.state().kiboDuelSlot ?? 1,
            'NPC progress increments retain the canonical selected preset',
        )
        assert(
            won.some(
                (packet) =>
                    packet.id === 10740 &&
                    packet.data.area_infos.some((row) => row.id === 1 && row.lvl === 3 && row.exp === 179),
            ),
        )
        assert.deepEqual(area().got_lvl_reward, [1])
        f.call('MultiCampaignQuit')
        f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 3 })
        assert.equal(f.state().kiboDuelSlot, 3)
        edit((s) => {
            // Trusted already-won3001/current terminal leaf checkpoint. The
            // actual gate completion below is TaskFinish; this is not a
            // second boss battle or a claim that its NPC/story was played.
            s.kiboDuelRecords[3001] = { id: 3001, star: 0, success_time: String(Math.floor(f.now())) }
            let task = s.tasks.find((row) => row.task_id === 400102)
            if (!task) task = acceptTask(graph, s, f.now(), [graph.end])
            task.nodes = [makeNode(graph, graph.end, s)]
            task.finish_nodes = [1, 5, 2, 3]
        })
        const active = f.state(),
            borrowed = structuredClone(active)
        borrowed.taskRecords.push({ task_id: 400102, count: 1, time: 1 })
        assert.deepEqual(
            reconcileDuelAreaLevels(tables, borrowed),
            [],
            'an active task wins over a retained completion ID',
        )
        assert.equal(borrowed.kiboDuelAreas[1].lvl, 3)
        f.store.flushPending()
        const before = f.state(),
            stored = sql(),
            encode = f.protocol.encode,
            groupType = f.protocol.byName.get('CSProtoKiboDuelGroupInfoSync').rsp
        f.protocol.encode = function (name, ...args) {
            if (name === groupType) throw Error('area-gate-finish-codec')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => f.call('TaskFinish', { u32: 400102 }), /area-gate-finish-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), stored)
        const finished = f.call('TaskFinish', { u32: 400102 }),
            ack = finished.findIndex((packet) => packet.id === f.protocol.byName.get('CSProtoTaskFinish').id),
            region = finished.find((packet) => packet.id === 10740)
        assert(region && finished.indexOf(region) < ack)
        assert.equal(region.data.use_slot, 3, 'a partial region update must not reset the client preset to0/1')
        assert(region.data.area_infos.some((row) => row.id === 1 && row.lvl === 4 && row.exp === 29))
        assert.equal(area().lvl, 4)
        assert.equal(area().exp, 29)
        assert.equal(mirror(f.state()), '29')
        for (const packet of finished.filter(
            (packet) => packet.id === f.protocol.byName.get('CSProtoSyncPlayerData').id,
        ))
            for (const attr of packet.data.attr_infos?.attrs ?? [])
                if (attr.attr_id === 501)
                    assert.equal(attr.attr_val, '29', 'no old post-ACK mirror may overwrite the remainder')
        assert.deepEqual(area().got_lvl_reward, [1])
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(f.state().pets, before.pets)
        assert.equal(f.state().player.basic_info.gold, before.player.basic_info.gold)
        assert(f.state().taskRecords.some((row) => row.task_id === 400102 && row.count === 1))
        assert(!f.state().tasks.some((row) => row.task_id === 400102))
        assert.deepEqual(JSON.parse(sql().state).kiboDuelAreas[1], area())
        const committed = structuredClone(area()),
            retry = f.call('TaskFinish', { u32: 400102 })
        assert(!retry.some((packet) => packet.id === 10740))
        assert.deepEqual(area(), committed)
        const grandfathered = structuredClone(f.state())
        grandfathered.taskRecords = grandfathered.taskRecords.filter((row) => row.task_id !== 400102)
        grandfathered.kiboDuelAreas[1] = { id: 1, lvl: 4, exp: 0, got_lvl_reward: [1] }
        assert.deepEqual(reconcileDuelAreaLevels(tables, grandfathered), [])
        assert.equal(grandfathered.kiboDuelAreas[1].lvl, 4, 'old earned levels are never rolled back')
        grandfathered.kiboDuelAreas[1] = { id: 1, lvl: 10, exp: 100, got_lvl_reward: [1] }
        creditDuelAreaExperience(tables, grandfathered, 501, 30)
        assert.equal(grandfathered.kiboDuelAreas[1].lvl, 10)
        assert.equal(grandfathered.kiboDuelAreas[1].exp, 130)
        const invalid = structuredClone(grandfathered)
        invalid.kiboDuelAreas[1].lvl = 999
        const invalidBefore = structuredClone(invalid)
        assert.throws(
            () => creditDuelAreaExperience(tables, invalid, 501, 30),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(invalid, invalidBefore)
        assert.throws(
            () => reconcileDuelAreaLevels(tables, invalid),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(invalid, invalidBefore)
        edit((s) => {
            // Saved by an earlier version after the task succeeded but before
            // banked XP reconciliation; no new experience or completion is added.
            s.kiboDuelAreas[1] = { ...committed, lvl: 3, exp: 179 }
            s.player.attr_infos.attrs.find((row) => row.attr_id === 501).attr_val = '179'
        })
        const savedAssets = structuredClone(f.state().player.sbag_infos),
            login = f.relogin(),
            synced = login.find((packet) => packet.id === 10740)
        assert.equal(area().lvl, 4)
        assert.equal(area().exp, 29)
        assert.equal(mirror(f.state()), '29')
        assert(synced.data.area_infos.some((row) => row.id === 1 && row.lvl === 4 && row.exp === 29))
        assert(!f.state().tasks.some((row) => row.task_id === 400102))
        assert.deepEqual(f.state().player.sbag_infos, savedAssets)
        assert.deepEqual(JSON.parse(sql().state).kiboDuelAreas[1], area())
    } finally {
        f.close()
    }
})
