import { enemyDefinition } from './enemy-state.js'
import { prepareEquipmentRules } from './equipment-command.js'
import { activeFormationManager } from './trial-actors.js'
import { Store } from './store.js'

const steps = [
    ['CSProtoMapLoadFinish', {}],
    ['CSProtoGamePause', { operate: true, game_time: '0' }],
    ['CSProtoGamePause', { operate: false, game_time: '0' }],
]
// Messages of the first minute of play. protobufjs compiles a type on first
// use; these cost about 40 ms together, all types would cost over 500 ms.
const messages = [
    'StateUpdate',
    'RequestHeroElement',
    'PlayerInfo',
    'CharDataGetAll',
    'WorldEcologyReset',
    'TaskClientTrace',
    'TryDeleteWorldObj',
    'ObjHatredIncSync',
    'PlayerHatredIncSync',
    'SkillStart',
    'SkillStop',
    'SkillFailVec',
    'SkillTimelinePosInfo',
    'BattleInfoReduce',
    'CreateBullet',
    'BulletActionChange',
    'ComboStart',
    'ComboEnd',
    'UpgradeOrnament',
]
function prepareMessages(protocol) {
    protocol.prepare(
        messages.flatMap((name) => {
            const entry = protocol.byName.get('CSProto' + name)
            return [entry?.req, entry?.rsp].filter(Boolean)
        }),
    )
}
const enemyKind = 3n << 56n
function nearestEnemy(tables, state) {
    const { map_id, pos } = state.world,
        rows = tables
            .get('worldmap_' + map_id)
            .filter((row) => row.cityId === map_id && row.position)
            .map((row) => {
                const [x, , z] = String(row.position).split('|')
                return [Math.hypot(x * 100 - (pos?.x ?? 0), z * 100 - (pos?.z ?? 0)), row.id]
            })
            .sort((a, b) => a[0] - b[0])
    for (const [, id] of rows.slice(0, 400)) {
        const guid = String(enemyKind | BigInt(id))
        if (enemyDefinition(tables, state, guid)?.pack_id) return guid
    }
}
// Move, meet the nearest enemy, start a skill and hit it once. Nothing dies, so
// no reward is drawn. Every step is optional: a save may have no such enemy.
async function rehearsePlay(game, id, call) {
    const { state } = game.store.load(id),
        manager = activeFormationManager(state),
        hero = manager?.groups.find((group) => group.id === manager.cur_group)?.control,
        config = state.player.heros_info.heros.find((row) => row.guid === hero)?.conf_id,
        skill = game.tables.find('hero', config)?.attackSkill,
        time = String(Date.now())
    const attempt = async (name, value) => {
        try {
            await call('CSProto' + name, value)
        } catch {}
    }
    if (!hero || !skill) return
    const { map_id, pos } = state.world
    for (let i = 0; i < 3; i++)
        await attempt('StateUpdate', {
            move_msg: { map_id, move: [{ uuid: hero, info: { pos, angle: 0, timestamp: time, is_ground: 1 } }] },
        })
    await attempt('RequestHeroElement', { u64s: [hero] })
    const enemy = nearestEnemy(game.tables, state)
    if (!enemy) return
    const verify_info = { source_type: 0, source_id: '0', battle_index: '1', related_index: '0', op_time: time }
    await attempt('TryCreateWorldObj', { objs: [enemy] })
    await attempt('ObjHatredIncSync', { inc: true, info: { id: enemy, player_obj_ids: [id] } })
    await attempt('PlayerHatredIncSync', { inc: true, info: { id: String(id), target_obj_ids: [enemy] } })
    await attempt('SkillStart', {
        unit_id: hero,
        skill: { skill_id: skill, slot: 1, begin_time: time, cd_time_p: time },
        op_time: time,
        verify_info,
    })
    for (let hit = 1; hit <= 3; hit++)
        await attempt('BattleInfoReduce', {
            base_time: time,
            uint64_dic: [hero, enemy, String(skill)],
            battle_info: [
                {
                    hurt_info: { from_id: '1', tar_id: '2', skill_id: '3', hp_change: -1, from_sp: 0, dmg_inc_id: hit },
                },
            ],
        })
    await attempt('SkillStop', { unit_id: hero, skill_id: skill, op_time: time, verify_info })
    await attempt('TryDeleteWorldObj', { u64s: [enemy] })
}
// Teleport, then enter and leave one dungeon. A scene change runs code that
// nothing before it needed, so the first one took several times as long.
async function rehearseScenes(game, id, call) {
    const { tables } = game,
        attempt = async (name, value) => {
            try {
                await call('CSProto' + name, value)
                return true
            } catch {}
        },
        { world, player } = game.store.load(id).state,
        point = tables
            .get('world_borthpos')
            .find((row) => row.cityId === world.map_id && world.points?.includes(row.id))
    if (point)
        for (let i = 0; i < 2; i++) {
            await attempt('WorldPoint', { point_id: point.id })
            await attempt('WorldPointAck', {})
            await attempt('EnterWorldMap', { map_id: world.map_id, point_id: point.id })
            await attempt('MapLoadFinish', {})
        }
    const lesson = tables.get('train_task').find((row) => {
        const [kind, level] = String(row.unlockCondition).split('#').map(Number)
        return [1, 2].includes(row.groupType) && kind === 2004 && level <= player.basic_info.lv
    })
    if (!lesson || !(await attempt('TeachStart', { id: lesson.taskid }))) return
    await attempt('EnterDungeonScene', {})
    await attempt('MultiCampaignPlayerLoaded', {})
    await attempt('CampaignQuit', {})
    await attempt('MapLoadFinish', {})
}
// Tables, task graphs and codecs load on first use. Without this the first
// player pays for hundreds of file reads while every other client waits.
// Rehearse one login in a private memory database before listening. The live
// database is only read, and no packet or change leaves this function.
export async function warmUp({ protocol, store, createGame, logger = console }) {
    const started = performance.now()
    let sample, rehearsal
    try {
        const recent = store.db
            .prepare(
                'SELECT a.id,a.open_id FROM players p JOIN accounts a ON a.id=p.account_id ORDER BY p.updated_at DESC LIMIT 1',
            )
            .get()
        if (recent) sample = { ...recent, state: store.load(recent.id).state }
        rehearsal = new Store(':memory:', { layoutVersion: 5 })
        const game = createGame(rehearsal)
        // Overlap cold 6060 / 9862 table reads with the existing rehearsal.
        // Failed reads never replace the real on-demand lookup.
        const taskTables = Promise.allSettled(
            ['story', 'task_step', 'reason_itemnum_change'].map((name) => game.tables.prefetch(name)),
        )
        if (sample) {
            rehearsal.db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('accounts',?)").run(sample.id - 1)
            rehearsal.login(sample.open_id, () => sample.state, { identityOnly: true })
        }
        const session = {},
            open_id = sample?.open_id ?? 'warm-up'
        let seq = 0
        const call = async (name, value) => {
            const entry = protocol.byName.get(name)
            await game.dispatch(session, {
                id: entry.id,
                seq: ++seq,
                payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0),
            })
        }
        await call('CSProtoLogin', { open_id })
        await call('CSProtoEnterGame', { open_id })
        for (const [name, value] of steps) await call(name, value)
        prepareMessages(protocol)
        prepareEquipmentRules(game)
        // A save inside a dungeon may have no such map; the login is still warm.
        await rehearsePlay(game, session.id, call).catch(() => {})
        await rehearseScenes(game, session.id, call).catch(() => {})
        for (const result of await taskTables)
            if (result.status === 'rejected') logger.warn?.('Task table warm-up skipped: ' + result.reason.message)
        logger.info?.(`Warm-up finished in ${Math.round(performance.now() - started)} ms`)
        return true
    } catch (error) {
        // An optimisation must never decide whether the server can start.
        logger.warn?.('Warm-up skipped: ' + error.message)
        return false
    } finally {
        rehearsal?.close()
    }
}
