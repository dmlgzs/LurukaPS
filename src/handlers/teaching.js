import { campaignReceiptMillis } from '../solo-campaign-time.js'
import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { teachingConfig } from '../teaching.js'
import { ensureStoryCampaignScene, storyCampaignSnapshot } from '../story-campaign.js'
import { worldSync } from './world.js'
import { snapshotDungeonParty } from '../dungeon-party-return.js'
import { syncBattle, syncDungeonEntryBattle } from '../battle.js'
import cooldownPolicy from '../../configs/dungeon-entry-cooldown-policy.json' with { type: 'json' }
import { syncStoryCampaignEnemies } from './story-campaign.js'
import { assertCurrentTeachingProofCapabilities } from '../teaching-kill-conditions.js'
import { activityTeachingCourse } from '../activity-teaching.js'

// The regular course page passes zero, then DoStart fills in the first
// type-110 event (1.1) or a visible one (1.0). This hint never grants a
// non-member course event credit. Retries must keep their original binding.
function teachingActivity(c, tables, train, id) {
    if (!id) return 0
    const catalog = c.activityCatalog
    ensure(catalog, 'Activity catalog unavailable', ErrorCode.GameConfig)
    const activity = catalog.rows.find((row) => row.id === id)
    ensure(activity, 'Teaching activity configuration unavailable', ErrorCode.NoActivityConf)
    ensure(activity.type === 110, 'Teaching activity type mismatch', ErrorCode.ActivityTypeNotEqual)
    const normalCourse = !c.campaignRestart && train.groupType === 2 && train.UnlockDefault === 1
    const defaultHint = normalCourse && catalog.rows.find((row) => row.type === 110) === activity
    if (!activityTeachingCourse(tables, id, train.taskid)) {
        ensure(
            defaultHint || (normalCourse && catalog.active(activity, c.state, c.now)),
            'Teaching course does not belong to the activity',
            ErrorCode.InvalidArgument,
        )
        return 0
    }
    const window = catalog.window(activity, c.now)
    const open = c.now >= window.start_time && c.now <= window.end_time
    const eligible = open && catalog.unlocked(activity, c.state)
    // LOCAL: the grid client's regular page fills the same event ID even
    // when the event cannot be entered. Only the ordinary lesson is allowed.
    if (!eligible && defaultHint && c.worldGridActive) return 0
    ensure(open, 'Teaching activity is closed', ErrorCode.ActivityNotOpen)
    ensure(eligible, 'Teaching activity is locked', ErrorCode.TeachUnlock)
    return id
}

export function registerTeaching(on, tables) {
    on('TeachStart', (c, r) => {
        const train = tables.get('train_task').find((row) => row.taskid === r.id)
        ensure(train, 'Unknown teaching task', ErrorCode.TrainTaskConfNone)
        // groupType is the UI's battle/hero/duel category; taskType has a
        // different numbering. The separately retained historical duel receiver
        // is not evidence of a current group3 teaching entry.
        ensure([1, 2].includes(train.groupType), 'Unsupported teaching task type', ErrorCode.TeachTypeNotExit)
        ensure(!c.state.storyCampaign?.teaching_id, 'Another teaching task is active', ErrorCode.IsTeaching)
        ensure(
            !c.state.storyCampaign && !c.state.entrust?.run && !c.state.cultTrial && !c.state.multiCampaign,
            'Another dungeon is active',
            ErrorCode.InvalidLogic,
        )
        const parts = String(train.unlockCondition).split('#').map(Number)
        const [kind, level] = parts
        ensure(
            parts.length === 2 && parts.every(Number.isInteger) && level > 0,
            'Invalid teaching unlock condition',
            ErrorCode.GameConfig,
        )
        ensure(kind === 2004, 'Teaching unlock condition type is not supported', ErrorCode.InvalidLogic)
        ensure(c.state.player.basic_info.lv >= level, 'Teaching task is locked', ErrorCode.TeachUnlock)
        const config = teachingConfig(tables, tables.find('dungeon', train.dungeonId))
        assertCurrentTeachingProofCapabilities(tables, config)
        const activityId = teachingActivity(c, tables, train, r.activity_id)
        // Only a forced roster suspends the whole permanent party. A retry
        // inherits the original snapshot in restartStoryCampaign.
        const w = c.state.world
        const party =
            !c.campaignRestart &&
            config.scenes.every(({ trialGroupId }) => tables.find('heropet_interim_group', trialGroupId)?.force === 1)
                ? snapshotDungeonParty(c, false, { suspendEnergy: true })
                : undefined
        const run = (c.state.storyCampaign = {
            ...(party ? { return_party: party } : {}),
            dungeon_id: config.dungeon.id,
            group_id: config.dungeon.groupId,
            difficulty: config.dungeon.dungeonGroupOrder,
            instance_id: c.state.nextStoryCampaignInstanceId ?? 1,
            teaching_id: train.taskid,
            teaching_activity: activityId,
            scenes: config.scenes.map((x) => x.scene.id),
            map_id: config.scenes[0].scene.id,
            task_ids: [],
            completed_scenes: [],
            stage_index: 0,
            status: 2,
            start_time: c.now,
            return_world: {
                map_id: w.map_id,
                point_id: w.point_id,
                area_id: w.area_id,
                pos: { ...w.pos },
                angle: w.angle,
            },
        })
        c.state.nextStoryCampaignInstanceId = run.instance_id + 1
        Object.assign(w, tables.position(config.scenes[0].point))
        delete c.state.combat
        ensureStoryCampaignScene(tables, c.state, c.now, campaignReceiptMillis(c))
        c.pushBefore('CSProtoTeachInfoSync', { u32s: c.state.teachingRecords ?? [] })
        c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state))
        const publishScene = worldSync(
            { ...c, push: c.pushBefore },
            { campaign_start: { group_id: run.group_id, difficulty: run.difficulty } },
            c.campaignRestart && c.previousMapId === c.state.world.map_id ? 49 : 256,
            false,
            { deferPublish: true, preparedDungeonInfo: true },
        )
        const publish = () => {
            const entry = { ...c, push: c.pushBefore }
            const first = config.scenes[0].trialGroupId
            // The same-room retry may retain its actors. A new trial instead
            // receives its first real skill list at 5987, after CutWorld.
            const ready =
                c.state.trialGroup?.current_source === 'scene' && c.state.trialGroup.current_group_id === first
            if (cooldownPolicy.localFreshOrRetry.teaching && ready) syncDungeonEntryBattle(entry, publishScene)
            else {
                if (cooldownPolicy.localFreshOrRetry.teaching) run.pending_teaching_cooldowns = first
                publishScene()
                syncBattle(entry)
            }
            syncStoryCampaignEnemies(c)
        }
        if (c.deferCampaignPublish) return publish
        publish()
        return {}
    })
}
