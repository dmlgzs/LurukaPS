import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { fundCurrentCombatActors, qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { sceneData, showcaseFixture } from './scene-showcase-fixture.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { gridAnchor } from '../src/home-grid.js'
import { TaskGraphs, makeNode, nodeConditions } from '../src/tasks.js'
import { deliveryRequirements } from '../src/task-delivery.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { configTime } from '../src/time-definitions.js'
import { requireBattlePass } from '../src/battle-pass.js'

// Every configured row of these requests is exercised with the loaded tables.
const tables = new Tables(configuration().tables)
function fixture(t, name, clock = 1800000000) {
    const f = petModelFixture('table-wide-' + name)
    t.after(() => f.store.close())
    f.now = clock
    f.game.clock = () => f.now
    f.edit = (change) => f.store.transact(f.session.id, 0, change)
    f.reply = (request, body) => {
        const packets = f.call(request, body),
            { id, rsp } = f.protocol.byName.get('CSProto' + request)
        return rsp && f.protocol.decode(rsp, packets.find((packet) => packet.id === id).payload)
    }
    f.edit((state) => {
        state.player.basic_info.lv = 60
        state.tasks = []
        state.taskRecords = tables.get('task').map((row) => ({ task_id: row.id, count: 1, time: 1 }))
    })
    return f
}
const give = (state, itemtype, itemid, itemnum = 1) => grantRewards(tables, state, [{ itemtype, itemid, itemnum }])
// Reports every refused row at once instead of stopping at the first one.
function each(rows, label, run) {
    assert(rows.length, 'the tables have rows to check')
    const refused = []
    for (const row of rows)
        try {
            run(row)
        } catch (error) {
            refused.push(`${label(row)}: ${error.message}`)
        }
    assert.deepEqual(refused, [])
}

test('every checkpoint opens and closes in its own map', (t) => {
    const f = fixture(t, 'checkpoints')
    each(
        tables.get('world_borthpos').filter((row) => row.type === 4),
        (row) => row.id,
        ({ id, cityId }) => {
            f.edit((state) => (state.world.map_id = cityId))
            assert(f.reply('WorldCheckpointOpen', { checkpoint_id: id }).u32s.includes(id))
            f.call('WorldCheckpointClose', { checkpoint_id: id, checkpoint_info: {} })
            assert.deepEqual(f.state().worldCheckpoints?.[cityId]?.[id]?.sources ?? {}, {})
        },
    )
})

test('every exclusive pet is claimed once at its favorability', (t) => {
    const f = fixture(t, 'exclusive-pets')
    each(
        tables.get('char_kibo').filter((row) => row.getType === 1),
        (row) => row.id,
        ({ id, unlockCondition }) => {
            const find = (state) => state.player.heros_info.heros.find((hero) => hero.conf_id === id)
            f.edit((state) => {
                if (!find(state)) give(state, 1, id)
                find(state).favorability_lv = Number(unlockCondition.split('#')[2])
            })
            const config_id = Number(tables.find('hero', id).kiboId),
                count = f.state().pets.length
            f.call('PetGetCharKibo', { hero_guid: find(f.state()).guid, config_id })
            assert.equal(f.state().pets.length, count + 1)
            assert.equal(f.state().pets.at(-1).config_id, config_id)
        },
    )
})

test('every soul essence story is recorded', (t) => {
    const f = fixture(t, 'soul-stories')
    each(
        tables.get('soulessence').filter((row) => row.story),
        (row) => row.id,
        ({ id }) => {
            f.edit((state) => give(state, 9, id))
            f.call('LiZiStoryRecored', { cfg_id: id })
        },
    )
})

test('every task delivery accepts the items it asks for', (t) => {
    const f = fixture(t, 'deliveries'),
        graphs = new TaskGraphs(tables),
        requests = { 2501: 'TaskSubmitItem', 2513: 'TaskSubmitItemType', 2514: 'TaskSubmitItemChoose' },
        rows = tables
            .get('task')
            .flatMap(({ id }) =>
                [...graphs.get(id).nodes].flatMap(([node, config]) =>
                    nodeConditions(config).flatMap((condition, index) =>
                        requests[condition.conditionId] ? [{ id, node, condition, index }] : [],
                    ),
                ),
            )
    each(
        rows,
        (row) => `${row.id}:${row.node}:${row.index}`,
        ({ id, node, condition, index }) => {
            const { data, mode, total, allowedIds, requirements } = deliveryRequirements(condition),
                source = data.itemBigType === 15 ? 'accessory' : 'common_item',
                items =
                    mode === 'exact'
                        ? [...requirements].map(([key, item_count]) => {
                              const [item_type, item_id] = key.split(':').map(Number)
                              return { item_type, item_id, item_count }
                          })
                        : [
                              {
                                  item_type: data.itemBigType,
                                  item_id:
                                      mode === 'choice'
                                          ? allowedIds[0]
                                          : tables.get(source).find((row) => row.type === data.itemType).id,
                                  item_count: total,
                              },
                          ],
                map = data.mapId || condition.__type_TaskConditionBaseData?.mapData?.sceneId
            f.edit((state) => {
                if (map) state.world.map_id = map
                const active = { ...makeNode(graphs.get(id), node, state), client_before: true }
                state.tasks = [{ task_id: id, start_time: 1, finish_nodes: [], reward_nodes: [], nodes: [active] }]
                for (const item of items) give(state, item.item_type, item.item_id, item.item_count)
            })
            f.call(requests[condition.conditionId], { task_id: id, node_id: node, node_index: index, items })
            const task = f.state().tasks.find((row) => row.task_id === id)
            assert(!task || task.nodes.find((row) => row.node_id === node)?.node_values[index] !== 0)
        },
    )
})

test('every first boss chest opens after a real defeat and pays once', (t) => {
    const f = fixture(t, 'boss-chests'),
        world = new WorldObjectCatalog(tables)
    f.edit((state) => {
        qualifyCurrentCombatWorld(tables, state)
        fundCurrentCombatActors(tables, state)
    })
    let hit = 0
    each(
        tables.get('boss_first_chest_drop'),
        (row) => row.id,
        ({ id, WorldFilter }) => {
            const [map, object] = WorldFilter.split('|').map(Number),
                root = (3n << 56n) | BigInt(object),
                group = tables.find('world_enemy_group', world.object(map, object).row.expandId),
                targets = String(group.enemyList)
                    .split('|')
                    .filter(Boolean)
                    .map((_, slot) => String(root | (BigInt(slot) << 32n)))
            f.edit((state) => {
                state.world.map_id = map
                state.world.pos = { ...world.object(map, object).pos }
                state.worldObjects = {}
                delete state.combat
            })
            const manager = f.state().player.group_mgrs.find((row) => row.type === 1),
                actor = manager.groups.find((row) => row.id === manager.cur_group).control
            // One hit stops at the end of a life bar, and large bosses have two.
            for (let bar = 0; bar < 2; bar++) {
                f.now++
                f.call('BattleInfoReduce', {
                    base_time: String(f.now * 1000),
                    uint64_dic: [actor, ...targets],
                    battle_info: targets.map((target, index) => ({
                        hurt_info: {
                            from_id: '1',
                            tar_id: String(index + 2),
                            hp_change: -enemyDefinition(tables, f.state(), target).max_hp,
                            dmg_inc_id: ++hit,
                            verify_info: { op_time: '0' },
                        },
                    })),
                })
            }
            assert(f.reply('WorldBossChestGetReq', { u32: id }).rewards.length)
            assert.deepEqual(f.reply('WorldBossChestGetReq', { u32: id }).rewards, [])
        },
    )
})

test('the soul essence choice of every battle pass season can be taken', (t) => {
    each(
        tables.get('battle_pass'),
        (row) => row.id,
        (season) => {
            const f = fixture(t, 'battle-pass-' + season.id, configTime(season.startTime) + 86400)
            const row = tables
                    .get('battle_pass_reward')
                    .find((reward) => reward.teamId === season.rewardId && reward.soulessenceMark === 1),
                [box] = parseRewards(row.advancedReward),
                [option] = parseRewards(tables.find('common_item', box.itemid).giftBagReward)
            f.edit((state) => {
                const { ledger } = requireBattlePass({ tables, state, now: f.now, pushBefore() {}, push() {} })
                Object.assign(ledger, { pay_state: 1, level: row.level })
            })
            // The page stores the box first and opens it from the bag.
            const level = { level: row.level, is_paid: true }
            assert.equal(f.reply('BattlePassGetLevelReward', level).rewards[0].itemid, box.itemid)
            const { rewards } = f.reply('UseItem', {
                itemid: box.itemid,
                num: 1,
                args: [option.itemtype, option.itemid],
            })
            assert.equal(rewards[0].itemid, option.itemid)
        },
    )
})

test('every exchange with a single recipe pays its output', (t) => {
    const f = fixture(t, 'exchange'),
        recipes = tables.get('common_item_change'),
        source = (row) => `${row.itemType}:${row.itemId}`
    each(
        recipes.filter((row) => recipes.filter((other) => source(other) === source(row)).length === 1),
        (row) => row.id,
        ({ itemId, itemType, itemNum, change }) => {
            f.edit((state) => give(state, itemType, itemId, itemNum))
            const { rewards } = f.reply('ExchangeItem', { item_id: itemId, item_type: itemType, item_num: 1 })
            assert.equal(rewards[0].itemid, parseRewards(change)[0].itemid)
        },
    )
})

test('a mail is kept and released as a favorite', (t) => {
    const f = fixture(t, 'mail'),
        [{ mail_id }] = f.reply('ListMails', { list_type: 1, limit: 1 }).mails
    for (const favorite of [true, false]) {
        f.call('MailFavorite', { mail_id, favorite })
        assert.equal(!!f.state().mail.find((row) => String(row.guid) === String(mail_id)).collect, favorite)
    }
})

test('a placed dorm takes a new name', (t) => {
    const f = fixture(t, 'dorm')
    f.edit((state) => {
        state.world.map_id = 701
        give(state, 13, 50021)
    })
    const { guid } = f.reply('BuildLocate', {
        build_id: 50021,
        locate: { block_id: 101, anchor: gridAnchor(-50, -15), direction: 0 },
    })
    f.call('HomeDormChangeName', { build_guid: guid, name: '新的家' })
    assert.equal(f.state().home.builds.find((row) => row.guid === guid).dorm.name, '新的家')
})

test('a scene showcase is saved', (t) => {
    const f = showcaseFixture('table-wide')
    t.after(() => f.store.close())
    f.store.transact(f.a.id, 0, (state) => {
        state.player.basic_info.lv = 60
        give(state, 5, 500023)
    })
    f.call(f.a, 'ChangeSceneShowcase', { data: sceneData(f, 1) })
    assert.equal(f.state(f.a).player.basic_info.scene_showcase[0].id, 1)
})

test('the difficulty of every map switches together', (t) => {
    const f = fixture(t, 'difficulty')
    for (const u32 of [2, 1]) {
        f.call('WorldDifficultySwitchAll', { u32 })
        assert(Object.values(f.state().worldDifficulties).some((row) => row.difficulty === u32))
    }
})

test('queries without an effect of their own are answered', (t) => {
    const f = fixture(t, 'queries')
    for (const [request, body] of [
        ['QueryHomeVisitorCount', { creator_id: f.session.id }],
        ['QueryHomeVisitRecord', { query_own: true }],
        ['QueryHomeVisitorList', { query_own: true }],
        ['GetMaxArealine', { area_id: 101001 }],
        ['TaskRandomArea', { u32: 1 }],
        ['CSCancelAllObj', {}],
        ['SkillEffectDone', { uuid: f.state().player.heros_info.heros[0].guid, skill_id: 1 }],
    ])
        assert.doesNotThrow(() => f.call(request, body), request)
})

test('an arena accepts the closed loading page and the entry skill report', (t) => {
    const f = npcArenaFixture('table-wide-arena', 1003)
    t.after(() => f.close())
    f.prepare()
    f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    f.call('MultiCampaignPlayerLoaded')
    f.call('MultiCampaignPlayerLoadFinish')
    f.call('MultiCampaignPlayerLoadingPageComplete')
    const actor = Object.values(f.state().combat.npcDuel.actors)[0]
    f.call('KiboCastUltraSkill', { guid: actor.uuid, cast_ultra_skill: true })
    assert.equal(f.state().combat.npcDuel.ultra_choices[actor.source_guid], true)
})
