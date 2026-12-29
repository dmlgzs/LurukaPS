import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { teachingConfig } from '../src/teaching.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { readDraftField } from '../src/dirty-rows.js'
import { readFormationManager } from '../src/trial-actors.js'
import { reconcileTechnologyPoints } from '../src/technology-points.js'
import { syncLinkPower } from '../src/currency.js'
import { committedPlayer } from './helpers/committed-player.js'

test('current teaching completion replaces a sealed record list and retains earlier completions', () => {
    const f = petModelFixture('teaching-owned-receipt')
    try {
        const previous = f.tables.get('train_task').find((row) => row.taskid !== 301).taskid
        f.store.transact(f.session.id, 0, (state) => {
            state.world.map_id = 100
            state.tasks = []
            state.taskRecords = f.tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            state.player.basic_info.lv = 40
            reconcileTechnologyPoints(f.tables, state)
            syncLinkPower(f.tables, state)
            state.teachingRecords = [previous]
        })
        f.call('TeachStart', { id: 301 })
        const run = f.state().storyCampaign,
            route = teachingConfig(f.tables, f.tables.find('dungeon', run.dungeon_id)),
            final = route.scenes.at(-1)
        f.store.transact(f.session.id, 0, (state) => {
            // A trusted last-scene checkpoint, using the current route.
            state.storyCampaign.map_id = final.scene.id
            state.storyCampaign.completed_scenes = state.storyCampaign.scenes.slice(0, -1)
            state.storyCampaign.stage_index = 0
            delete state.storyCampaign.initialized_scene
            Object.assign(state.world, f.tables.position(final.point))
            ensureStoryCampaignScene(f.tables, state, 1800000000)
        })
        const state = f.state(),
            manager = readFormationManager(state),
            source = manager.groups.find((row) => row.id === manager.cur_group).control,
            enemies = state.storyCampaign.scene_objects
                .filter((row) => row.active !== false)
                .flatMap((row) => row.expand_data?.battle_group?.monsters ?? [])
                .filter((row) => row.hp > 0)
        assert(enemies.length > 0)
        f.call('BattleInfoReduce', {
            base_time: '1800000000001',
            uint64_dic: [source, ...enemies.map((row) => row.uid)],
            battle_info: enemies.map((row, index) => ({
                hurt_info: {
                    from_id: '1',
                    tar_id: String(index + 2),
                    hp_change: -row.hp,
                    dmg_inc_id: index + 1,
                },
            })),
        })
        const entry = f.protocol.byName.get('CSProtoEndDungeonScene'),
            handler = f.game.handlers.get(entry.id)
        let borrowed
        f.game.handlers.set(entry.id, (context, request) => {
            borrowed = readDraftField(context.state, 'teachingRecords')
            context.state.teachingRecords = Object.freeze(borrowed)
            return handler(context, request)
        })
        f.game.clock = () => 1800000097
        const won = f.call('EndDungeonScene', { result: 3 })
        const ids = won.map((p) => p.id)
        assert.deepEqual(
            ids.filter((id) => [9001, 9505].includes(id)),
            [9001, 9505],
        )
        const { infos } = f.protocol.decode(f.protocol.byId.get(9001).rsp, won.find((p) => p.id === 9001).payload)
        assert.deepEqual(
            infos.map((i) => [i.ins_id, i.success_time, i.ins_star]),
            [[run.dungeon_id, '97', 0]],
        )
        assert.deepEqual(borrowed, [previous])
        assert.deepEqual(f.state().teachingRecords, [previous, 301])
        assert.equal(f.state().storyCampaign.status, 3)
        f.game.handlers.set(entry.id, handler)
        assert(!f.call('EndDungeonScene', { result: 3 }).some((p) => p.id === 9001))
        assert.deepEqual(f.state().teachingRecords, [previous, 301])
        f.store.flushPending()
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.teachingRecords, [previous, 301])
        assert.equal(committedPlayer(f.store, f.session.id).persisted.storyInstanceSeconds[run.dungeon_id], '97')
    } finally {
        f.store.close()
    }
})
