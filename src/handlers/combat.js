import { publishMassKiboProgress } from '../mass-kibo.js'
import { playableEnemyScope } from '../playable-enemy-attempts.js'
import { stopArenaCastsOnWipe } from '../npc-kibo-interrupt.js'
import { findActor } from '../roster-index.js'
import { heroView, petView } from '../roster-draft.js'
import { syncBulletLinkVisual } from '../bullet-link-visual-sync.js'
import { ownedVehicle } from '../vehicles.js'
import { currentBulletSourceScope, sameBulletSourceScope } from '../bullet-source-scope.js'
import { recordSkillPosition } from '../skill-position-records.js'
import { recordAcceptedHeroSkill } from '../hero-skill-use-progress.js'
import { acceptedHeroSkillEvidence } from '../hero-skill-evidence.js'
import { recordHeroCooldown, recordPetCooldown, publishReadyChargeCooldowns } from '../hero-cooldowns.js'
import { advanceCombatEnergy, settleCombatEnergy } from '../combat-energy.js'
import { prepareDirectSp } from '../combat-direct-sp.js'
import { resetHitSpOnSkillStart, prepareHitSp, applySpRecovery } from '../combat-hit-sp.js'
import { recordAcceptedCharacterSkill } from '../character-skill-progress.js'
import { recordPeipeiRelease } from '../peipei-release-progress.js'
import { clearMorwynConsumeSource, morwynConsumeCandidate, morwynConsumeObserver } from '../morwyn-consume-progress.js'
import { clearStarbornCopySource, starbornCopyCandidate, starbornCopyObserver } from '../starborn-copy-progress.js'
import { recordCathbelleRelease } from '../cathbelle-release-progress.js'
import { rubyConsumeObserver, clearRubyConsumeSource } from '../ruby-consume-progress.js'
import { overlimitDamageElement, recordOverlimitDamageReport } from '../overlimit-damage-progress.js'
import { recordAcceptedHeroSkillKill } from '../hero-skill-kill-progress.js'
import { recordBossBreakKill } from '../boss-break-kill-progress.js'
import { settleLowHpBossDeaths } from '../boss-low-hp-progress.js'
import { recordPlayerDamageReport } from '../player-damage-progress.js'
import { characterSummonDamageSource } from '../character-summon-damage.js'
import { lumiDamageSource } from '../lumi-damage.js'
import { xiangziSummonDamageSource } from '../xiangzi-summon-damage.js'
import { characterDamageSourceMatcher } from '../character-damage-core.js'
import { youyouHeavyHitCandidate, youyouHeavyHitObserver } from '../youyou-heavy-hit-progress.js'
import { characterHealSource } from '../character-heal-progress.js'
import { teraraHealSource } from '../terara-heal-progress.js'
import { characterHealingSourceMatcher } from '../character-heal-core.js'
import { noDamageHeroLossObserver, settleNoDamageBossDeaths } from '../world-boss-no-damage.js'
import { xiaoyuBuffAddCandidate, xiaoyuBuffObserver } from '../xiaoyu-buff-progress.js'
import { nonoBreakObserver } from '../nono-break-progress.js'
import { abbyBreakObserver } from '../abby-break-progress.js'
import { bossRageCandidate, recordBossRage } from '../boss-rage-progress.js'
import { pengpengHitCandidate, pengpengHitObserver } from '../pengpeng-hit-progress.js'
import { mittySpawnCandidate, mittySpawnObserver } from '../mitty-spawn-progress.js'
import { metsaPickupCandidate, metsaPickupObserver } from '../metsa-pickup-progress.js'
import { faridahPursuitCandidate, faridahPursuitObserver } from '../faridah-pursuit-progress.js'
import { lilyGuardCandidate, lilyGuardObserver } from '../lily-guard-progress.js'
import { mapleSecondStageCandidate, mapleSecondStageObserver } from '../maple-second-stage-progress.js'
import { recordDamagePeakReport } from '../damage-peak-progress.js'
import { recordAcceptedParry } from '../parry-progress.js'
import { playerComboStartScope, recordPlayerComboCompletion } from '../combo-progress.js'
import { recordAcceptedPetSignature } from '../pet-signature-use-progress.js'
import { notifyConditionAchievements } from '../achievements.js'
import { recordNpcFastKill } from '../npc-fast-kill-progress.js'
import { currentCaptureResult } from '../pet-capture-scope.js'
import { observeAcceptedHeroVitals, invalidateTrackedHeroes, invalidateMedicineContext } from '../medicine-state.js'
import { materialStoryPending } from '../multiple-material-story.js'
import { ornamentSkills } from '../hero-equipment.js'
import { syncSkillTimelinePosition } from '../skill-timeline-sync.js'
import { recordAndSyncHandbookSkill } from '../pet-handbook-sync.js'
import { reviveFriendlyActor } from '../actor-revival.js'
import { rescueActors, cancelRescue } from '../actor-rescue.js'
import { recordNpcArenaDeaths } from '../npc-kibo-battle.js'
import { recordArenaHpStatistics, publishArenaStatistics } from '../npc-kibo-statistics.js'
import { recordArenaTrainerSkill, recordArenaTrainerStop } from '../npc-kibo-trainer-skills.js'
import { consumeArenaSummonSkillEcho } from '../npc-arena-summon-presentation.js'
import { recordArenaControlEvent } from '../npc-kibo-controls.js'
import { recordArenaGuideCost } from '../npc-kibo-guide-cost.js'
import { recordArenaDamageElement, arenaDamageRecord, arenaDamageElement } from '../npc-kibo-damage-inputs.js'
import { arenaNumericalConfig } from '../npc-kibo-damage-amounts.js'
import { arenaHurtIsDuplicate } from '../npc-kibo-hurt-receipts.js'
import { combatHurtIsDuplicate } from '../combat-hurt-receipts.js'
import { acceptedHurtNotification, hurtDictionary } from '../combat-hurt-notifications.js'
import { syncShield, removeShields, applyShieldDamage } from '../combat-shields.js'
import { friendlyPetTarget, changeFriendlyPetHealth } from '../friendly-pet-life.js'
import { friendlyPetBattleInfo, friendlyPetSp } from '../friendly-pet-state.js'
import { changeEnemyHp, enemyHpView } from '../enemy-hp-phases.js'
import { pushEnemyBattleInfo } from '../combat-hp-wire.js'
import { settleWorldEnemyKills } from '../world-enemy-rewards.js'
import { publishWorldEnemyFinish } from '../world-enemy-finish.js'
import { currentServerTransform, inactivePlayerTransform, changePlayerTransformHp } from '../player-transform-vitals.js'
import { recordArenaSkillOrigin, recordArenaBulletOrigin, recordArenaElementOrigin } from '../npc-kibo-origins.js'
import { recordArenaStageRoot } from '../npc-kibo-stage-buffs.js'
import { observeNpcWeatherExecution } from '../npc-weather-progress.js'
import {
    recordArenaSkillStart,
    recordArenaSkillStop,
    recordArenaPropertyChange,
    recordArenaSpElement,
    publishArenaSp,
} from '../npc-kibo-sp.js'
import { alliedCombatUnit, enemyDefinition } from '../enemy-state.js'
import { recordHeroDefeat } from '../hero-defeat-progress.js'
import { recordWildDefeat } from '../wild-defeat-progress.js'
import { recordTrackingDeath } from '../pet-tracking.js'
import { recordGuidedKill } from '../task-kills.js'
import { notifyActive } from '../daily-active.js'
import { finishEnemyGroupRelations, pruneInactiveCampaignRelations } from './world-combat.js'
import { playerDamageSourceMatcher } from '../damage-owner.js'
import { advanceEntrustCombat, syncEntrust } from './entrust.js'
import { expireSoloCampaign } from '../material-campaign-clock.js'
import { finishCampaignBattle, campaignReceiptMillis } from '../solo-campaign-time.js'
import { soloFormationDefeated } from '../current-dungeon-failure.js'
import { entrustDamageSnapshot } from '../entrust.js'
import { soloStatsRecorder, isDungeonBoss } from '../solo-dungeon-stats.js'
import {
    expireStoryWaveRequest,
    settleStoryCampaignScene,
    syncStoryCampaignDeaths,
    settleStoryCampaignDefeat,
} from './story-campaign.js'
import { observeTeachingSkill, observeTeachingElement } from '../teaching-kill-conditions.js'
import { advanceCultTrialCombat, expireCultTrialRequest } from '../cult-trial.js'
import { admitAbyssReport, advanceAbyssCombat, abyssPetVitals, updateAbyssPetHealth } from '../abyss-battle.js'
import { isRetiredTrialActor, temporaryHeroes, temporaryPets, activeFormationManager } from '../trial-actors.js'
import { ensure } from './common.js'
import { observeServerBreakElement, observeServerBreakHurt, tickServerBreaks, markBreakDelay } from '../combat-break.js'
import { observeBreakProperties } from '../combat-break-properties.js'
import { registerBreakCombine, recordBreakCombineDamage, observeBreakCombineCast } from '../combat-break-combine.js'
import { beginJointStrike, endJointStrike } from '../combat-joint-strike.js'
import { ErrorCode } from '../error-codes.js'
import { sharedHeroModules, heroBattleLimits, heroBattleConfig, petModules, pairs } from '../battle.js'
import { u64, expandBattleReport, combatState, boundedSet } from '../combat-state.js'
import { effectRecord, writeEffect } from '../damage-journal.js'
import { refreshHeroGradeElements } from '../hero-grade-elements.js'
import { cultPreviewRoster, cultPreviewSkill, cultPreviewReport } from '../cult-preview-initialization.js'
import { arenaElementPacket as elementReplayPacket } from '../npc-kibo-controls.js'
import {
    activateCombatGroup,
    combatEnemyRoot,
    combatEnemyReportIsCurrent,
    recordCombatEnemyDeath,
    rememberCombatEnemyPresentation,
} from '../combat-enemy-lifecycle.js'
const kinds = new Map()
function actorKind(id) {
    let kind = kinds.get(id)
    if (kind === undefined) {
        // Pure arithmetic on a checked identifier. Bounded, as clients choose it.
        if (kinds.size >= 4096) kinds.clear()
        kinds.set(id, (kind = Number(BigInt(id) >> 56n)))
    }
    return kind
}
export function actor(c, value) {
    if (c.sharedBattle) return c.sharedBattle.actor(value)
    const id = u64(value)
    ensure(id !== '0', 'Missing combat actor')
    const kind = actorKind(id)
    if (kind === 30 || kind === 31) {
        const m = activeFormationManager(c.state),
            g = m?.groups.find((x) => x.id === m.cur_group)
        ensure(
            c.state.abyssRun?.map_id === c.state.world.map_id &&
                g?.heros.some((x) => (kind === 30 ? x.hero_id === id : x.pet_id === id)),
            'Abyss actor is not in the active challenge team',
        )
    }
    if (kind === 1) ensure(!!findActor(heroView(c.state), id), 'Hero not owned')
    if (kind === 5)
        ensure(
            temporaryHeroes(c.state).some((h) => h.guid === id),
            'Trial hero not active',
        )
    if (kind === 2) ensure(!!findActor(petView(c.state), id), 'Pet not owned')
    if (kind === 9)
        ensure(
            temporaryPets(c.state).some((p) => p.guid === id),
            'Trial pet not active',
        )
    if (kind === 32) ownedVehicle(c.tables, c.state, id)
    return id
}
const itemSkillCatalogs = new WeakMap()
function isFormationPassive(c, skillId) {
    const manager = activeFormationManager(c.state),
        formation = manager?.groups.find((g) => g.id === manager.cur_group)
    const active = new Set((formation?.heros ?? []).map((h) => h.hero_id))
    return [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)].some(
        (hero) =>
            active.has(hero.guid) &&
            [
                String(
                    (heroBattleConfig(c.tables, hero) || c.tables.find('hero', hero.conf_id))?.passiveSkillList ?? '',
                ),
                ...ornamentSkills(c.tables, c.state, hero).map((skill) => skill.skill_id),
            ]
                .join('|')
                .split('|')
                .map(Number)
                .includes(skillId),
    )
}
function recordedFormationPassive(c, skillId, index) {
    const battle = c.state.combat
    if (battle?.map_id !== c.state.world.map_id) return false
    const prefix = `local-passive:${skillId}:`
    const matches = (key, cast) => key.startsWith(prefix) && cast?.unit_id === '0' && cast.skill?.skill_id === skillId
    if (index && index !== '0') {
        const key = prefix + index
        return matches(key, battle.skills?.[key])
    }
    return Object.entries(battle.skills ?? {}).some(([key, cast]) => matches(key, cast))
}
function localSkillSource(verify) {
    const sourceType = verify?.source_type ?? 0
    ensure(verify && Number.isInteger(sourceType) && sourceType >= 0 && sourceType <= 13, 'Invalid local skill source')
    // SWaitClient is only observed being copied from server SCElementInfo.
    // Its source_id is opaque server provenance, not ownership of a local
    // item/passive cast; no current local issuance/admission path is recovered.
    ensure(sourceType !== 13, 'Server-wait local skill provenance is unavailable', ErrorCode.FunctionClosed)
}
function skillActorKey(c, request, skillId, stopping = false) {
    if (u64(request.unit_id) !== '0') return actor(c, request.unit_id)
    let skills = itemSkillCatalogs.get(c.tables)
    if (!skills) {
        skills = new Set(c.tables.get('battlefield_item').flatMap((item) => [...pairs(item.skillList).values()]))
        itemSkillCatalogs.set(c.tables, skills)
    }
    // Scene battle items can have selfId=0. Match the configured item skill,
    // then track its cast by verify index, never by the player's current hero.
    // Equipment updates can remove the passive before its matching stop arrives.
    // Only an already authorized cast in this world may finish after removal.
    const passive =
        isFormationPassive(c, skillId) ||
        (stopping && recordedFormationPassive(c, skillId, String(request.verify_info?.related_index ?? '0')))
    ensure(skills.has(skillId) || passive, 'Missing combat actor')
    const verify = request.verify_info
    // Battle.proto SkillVerifyType describes the trigger (skill, effect,
    // bullet, behavior, etc.), not actor ownership. Chained item casts use
    // Skill=1 and related_index; source_id is provenance, not a unit GUID.
    localSkillSource(verify)
    const index = u64(stopping ? verify.related_index : verify.battle_index)
    ensure(index !== '0', 'Missing local item skill index')
    return passive ? `local-passive:${skillId}:${index}` : `local-item:${index}`
}
function limits(c, id) {
    const hero = findActor(heroView(c.state), id) ?? temporaryHeroes(c.state).find((h) => h.guid === id)
    return hero ? heroBattleLimits(sharedHeroModules(c.tables, c.state, hero)) : null
}
export function registerCombat(on) {
    const characterDamagePrograms = [characterSummonDamageSource, lumiDamageSource, xiangziSummonDamageSource]
    const characterHealingPrograms = [characterHealSource, teraraHealSource]
    registerBreakCombine(on)
    on('TeamCombineAttackBegin', (c, r) => beginJointStrike(c, r, actor(c, r.uuid)))
    on('SkillTimelinePosInfo', syncSkillTimelinePosition)
    on('AddBulletBattleLinkNode', syncBulletLinkVisual)
    on('ReportSKillVector3', recordSkillPosition)
    on('RescueObj', rescueActors)
    on('RescueCancel', cancelRescue)
    on('ReviveHero', reviveFriendlyActor)
    const startSkill = (c, r) => {
        if (consumeArenaSummonSkillEcho(c, r)) return
        if (isRetiredTrialActor(c.state, r.unit_id) || inactivePlayerTransform(c.tables, c.state, r.unit_id)) return
        if (cultPreviewSkill(c, r)) return
        const id = skillActorKey(c, r, r.skill?.skill_id)
        clearRubyConsumeSource(c, id, r)
        clearMorwynConsumeSource(c, r)
        clearStarbornCopySource(c, r)
        if (currentCaptureResult(c.state, id)) return
        ensure(r.skill?.skill_id > 0, 'Missing skill')
        const battle = combatState(c.state, c.now)
        recordArenaTrainerSkill(c, id, r)
        if (recordArenaSkillStart(c, id, r) === false) return
        observeBreakCombineCast(c, id, r)
        recordArenaSkillOrigin(c, r)
        observeTeachingSkill(c, id, r)
        boundedSet(
            battle.skills,
            id,
            { unit_id: u64(r.unit_id), skill: structuredClone(r.skill), op_time: u64(r.op_time), updated_at: c.now },
            256,
        )
        const hero = findActor(heroView(c.state), id) ?? temporaryHeroes(c.state).find((h) => h.guid === id),
            config = hero && (heroBattleConfig(c.tables, hero) || c.tables.find('hero', hero.conf_id))
        if (config && pairs(config.skillList).get(4) === r.skill.skill_id) {
            settleCombatEnergy(c, id)
            const value = c.state.player.heros_info.battle_infos.find((h) => h.hero_id === id)
            if (value) {
                value.sp = 0
                if (battle.energyRemainders) battle.energyRemainders[id] = 0
                if (battle.energyNaturalRemainders) battle.energyNaturalRemainders[id] = 0
                c.push('CSProtoObjBattleInfoSync', {
                    infos: [{ uuid: id, hp: value.hp, sp: 0, alive_state: value.alive_state, reason: 0 }],
                })
            }
        }
        const p = findActor(petView(c.state), id) ?? temporaryPets(c.state).find((pet) => pet.guid === id)
        if (p) {
            recordPetCooldown(c, p, r)
            const signature = String(c.tables.find('pet', p.config_id)?.signatureSkillList ?? '')
                .split('|')[0]
                ?.split('#')
                .map(Number)
            if (signature?.[1] === r.skill.skill_id) {
                settleCombatEnergy(c, id)
                battle.petSp ??= {}
                battle.petSp[id] = 0
                if (battle.energyRemainders) battle.energyRemainders[id] = 0
                if (battle.energyNaturalRemainders) battle.energyNaturalRemainders[id] = 0
                c.push('CSProtoObjBattleInfoSync', { infos: [{ uuid: id, sp: 0, reason: 0 }] })
            }
            const beforeWindowNotice = c.state.petSkillWindowProgress?.noticeRevision ?? 0
            const acceptedSignature = recordAcceptedPetSignature(c, p, r)
            if (acceptedSignature) notifyConditionAchievements(c, 'pet-signature-use')
            if ((c.state.petSkillWindowProgress?.noticeRevision ?? 0) !== beforeWindowNotice)
                notifyConditionAchievements(c, 'pet-signature-window')
            recordAndSyncHandbookSkill(c, p, r, acceptedSignature)
        }
        const heroSkillProof = acceptedHeroSkillEvidence(c, hero, r)
        resetHitSpOnSkillStart(c, id, r)
        recordHeroCooldown(c, hero, r, heroSkillProof)
        if (recordAcceptedHeroSkill(c, hero, r, heroSkillProof)) notifyConditionAchievements(c, 'hero-skill-use')
        if (recordAcceptedCharacterSkill(c, hero, r, heroSkillProof)) notifyConditionAchievements(c, 'character-skill')
        if (recordPeipeiRelease(c, hero, r)) notifyConditionAchievements(c, 'peipei-release')
        if (recordCathbelleRelease(c, hero, r)) notifyConditionAchievements(c, 'cathbelle-release')
    }
    on('SkillStart', (c, r) =>
        c.state.sharedTeamRun ? c.sharedTeamRuns.syncSkill(c, r, 'start', startSkill) : startSkill(c, r),
    )
    const stopSkill = (c, r) => {
        if (consumeArenaSummonSkillEcho(c, r, true)) return
        if (isRetiredTrialActor(c.state, r.unit_id) || inactivePlayerTransform(c.tables, c.state, r.unit_id)) return
        if (cultPreviewSkill(c, r, true)) return
        const skillId = Number(u64(r.skill_id))
        if (
            u64(r.unit_id) === '0' &&
            (isFormationPassive(c, skillId) || recordedFormationPassive(c, skillId)) &&
            r.verify_info &&
            u64(r.verify_info.battle_index) === '0' &&
            u64(r.verify_info.related_index) === '0'
        ) {
            localSkillSource(r.verify_info)
            const battle = combatState(c.state, c.now)
            for (const [key, cast] of Object.entries(battle.skills))
                if (key.startsWith('local-passive:' + skillId + ':') && cast.unit_id === '0') delete battle.skills[key]
            return
        }
        const id = skillActorKey(c, r, Number(u64(r.skill_id)), true),
            battle = combatState(c.state, c.now),
            active = battle.skills[id]
        recordArenaTrainerStop(c, id, r)
        recordArenaSkillStop(c, id, r)
        observeBreakCombineCast(c, id, r, true)
        if (active && String(active.skill.skill_id) === u64(r.skill_id)) delete battle.skills[id]
    }
    on('SkillStop', (c, r) =>
        c.state.sharedTeamRun ? c.sharedTeamRuns.syncSkill(c, r, 'stop', stopSkill) : stopSkill(c, r),
    )
    const createBullets = (c, r) => {
        if (isRetiredTrialActor(c.state, r.unit_id) || inactivePlayerTransform(c.tables, c.state, r.unit_id)) return
        const unit = actor(c, r.unit_id),
            items = r.bullet_info ?? []
        if (currentCaptureResult(c.state, unit)) return
        ensure(items.length <= 256, 'Too many bullets')
        const battle = combatState(c.state, c.now),
            sourceScope = c.state.sharedTeamRun ? null : currentBulletSourceScope(c)
        let births
        for (const bullet of items) {
            const id = u64(bullet.bullet_id)
            ensure(id !== '0' && bullet.config_id > 0, 'Invalid bullet')
            const previous = battle.bullets[id]
            ensure(
                !previous ||
                    (sourceScope && !sameBulletSourceScope(previous.source_scope, sourceScope)) ||
                    previous.unit_id === unit,
                'Bullet belongs to another actor',
                ErrorCode.InvalidTarget,
            )
            recordArenaBulletOrigin(c, unit, bullet)
            if (mittySpawnCandidate(bullet)) {
                births ??= mittySpawnObserver(c, unit, r)
                births.bullet(bullet)
            }
            boundedSet(
                battle.bullets,
                id,
                {
                    unit_id: unit,
                    info: structuredClone(bullet),
                    op_time: u64(r.op_time),
                    updated_at: c.now,
                    ...(sourceScope ? { source_scope: sourceScope } : {}),
                },
                2048,
            )
        }
        if (births?.finish()) notifyConditionAchievements(c, 'mitty-spawn')
    }
    on('CreateBullet', (c, r) =>
        c.state.sharedTeamRun ? c.sharedTeamRuns.createBullets(c, r, createBullets) : createBullets(c, r),
    )
    const changeBullets = (c, r) => {
        const actions = r.action_info ?? []
        ensure(actions.length <= 256, 'Too many bullet actions')
        const battle = combatState(c.state, c.now)
        for (const action of actions) {
            if (
                isRetiredTrialActor(c.state, action.unit_id) ||
                inactivePlayerTransform(c.tables, c.state, action.unit_id)
            )
                continue
            const id = u64(action.bullet_id),
                unit = actor(c, action.unit_id),
                bullet = battle.bullets[id]
            if (!bullet) continue
            ensure(bullet.unit_id === unit, 'Bullet actor mismatch')
            bullet.action = structuredClone(action)
            bullet.updated_at = c.now
        }
    }
    on('BulletActionChange', (c, r) =>
        c.state.sharedTeamRun ? c.sharedTeamRuns.changeBullets(c, r) : changeBullets(c, r),
    )
    on(
        'ComboStart',
        (c) => {
            const scope = playerComboStartScope(c)
            combatState(c.state, c.now).combo = {
                active: true,
                started_at: c.now,
                ...(scope ? { source_scope: scope } : {}),
            }
        },
        { local: true },
    )
    on(
        'ComboEnd',
        (c, r) => {
            const battle = combatState(c.state, c.now)
            const previous = battle.combo
            battle.combo = {
                ...battle.combo,
                active: false,
                ended_at: c.now,
                count: r.combo_num ?? 0,
                reported_damage: u64(r.combo_damage),
            }
            if (recordPlayerComboCompletion(c, previous, battle.combo)) notifyConditionAchievements(c, 'player-combo')
        },
        { local: true },
    )
    const reduceBattleInfo = (c, r) => {
        let abyssPlan
        if (c.state.abyssRun?.map_id === c.state.world.map_id) {
            abyssPlan = admitAbyssReport(c)
            if (!abyssPlan) return {}
        }
        const rows = expandBattleReport(r, c.decodedBattleReport === r && !c.sharedBattle),
            previewRows = cultPreviewReport(c, rows)
        if (previewRows?.size === rows.length) return {}
        const battle = combatState(c.state, c.now),
            arenaKillsBefore = battle.npcDuel?.accepted_kill_events,
            changed = new Map(),
            maximums = new Map(),
            friendlyTargets = new Map(),
            enemyHurts = [],
            overlimitCounts = new Map(),
            deadGroups = new Set()
        const entrustRun =
            c.state.entrust?.run?.map_id === c.state.world.map_id && c.state.entrust.run.status === 2
                ? c.state.entrust.run
                : null
        const stats = soloStatsRecorder(c, entrustRun)
        const effectCursor = {}
        let entrustDamageChanged = false,
            activeChanged = false,
            fallenHeroes,
            shieldDraft,
            energyTrace,
            bossTrace,
            nearDeathTrace,
            cultScoreDirty = false,
            ownedDeaths,
            worldFinishes,
            arenaKillNotices,
            playerDamage = 0n,
            characterHealingCounts,
            effectAcquisitions,
            seedContacts,
            pursuitExecutions,
            automaticGuards,
            secondStages,
            rubyConsumption,
            morwynConsumption,
            copiedMarks,
            characterBreaks,
            dragonBreaks,
            continuousHits,
            fireworkHits,
            characterDamageCounts,
            effectiveDamagePeak = 0,
            nativeDamagePeak = 0
        const ownedDamageSource = playerDamageSourceMatcher(c.state)
        const characterDamageSource = characterDamageSourceMatcher(c, characterDamagePrograms)
        const characterHealingSource = characterHealingSourceMatcher(c, characterHealingPrograms)
        const observeNoDamageHeroLoss = noDamageHeroLossObserver(c)
        tickServerBreaks(c)
        const entity = (id) => c.sharedBattle?.enemy(id) ?? battle.entities[id]
        const energy = advanceCombatEnergy(c, battle, changed, {
                petVitals: (id) => abyssPetVitals(c, id) ?? friendlyPetBattleInfo(c.state, id),
            }),
            reportSp = energy.report
        const currentSp = (id) => {
            if (!id || id === '0') return undefined
            if (battle.npcDuel?.actors[id]) return entity(id)?.sp
            return (
                energy.heroInfo(id)?.sp ??
                battle.petSp?.[id] ??
                entity(id)?.sp ??
                c.sharedBattle?.spawned(id)?.vitals?.sp
            )
        }
        const preparedGroups = new Set(),
            fixedSpawns = c.fixedSpawns ?? new Map()
        const prepareEnemy = (id) => {
            if (c.sharedBattle) return c.sharedBattle.definition(id)
            let definition = enemyDefinition(c.tables, c.state, id, fixedSpawns)
            const root = combatEnemyRoot(id)
            if (!definition || definition.npc_duel || !root || preparedGroups.has(root)) return definition
            const count = definition.group_size ?? 1
            if (!Number.isSafeInteger(count) || count < 1 || count > 256) return definition
            const packIds = Array.from(
                { length: count },
                (_, slot) =>
                    enemyDefinition(c.tables, c.state, (BigInt(root) | (BigInt(slot) << 32n)).toString(), fixedSpawns)
                        ?.pack_id,
            )
            // An incomplete actor source cannot establish an encounter roster.
            // Keep its existing damage path rather than inventing other slots.
            if (!packIds.every((pack) => Number.isSafeInteger(pack) && pack > 0)) return definition
            const current = battle.enemyActivations?.[root]
            let sourceScope = current?.scopeKey,
                sourceTime = current ? Math.floor(c.now * 1000) : 0,
                sourceKind = current?.sourceKind ?? 'explicit'
            const automatic = !current || current.sourceKind !== 'explicit'
            if (automatic && BigInt(id) >> 56n === 3n) {
                sourceScope = `runtime:${battle.runtimeEpoch}:world:${battle.map_id}:${root}`
                sourceTime = battle.runtimeActivatedAtMs
                sourceKind = 'runtime'
            }
            if (automatic && BigInt(id) >> 56n === 4n && definition.activation_source) {
                const source = definition.activation_source
                sourceScope = `task:${source.task_id}:${source.task_epoch}:${source.owner_kind}:${source.owner_id}:${battle.map_id}:${root}`
                sourceKind = 'task'
            }
            if (automatic && BigInt(id) >> 56n === 7n) {
                for (const [key, entry] of Object.entries(c.state.playableEnemies ?? {})) {
                    if (!key.startsWith(battle.map_id + ':')) continue
                    const source = entry.entities?.find((entity) => entity.uuid === id)
                    if (
                        !source ||
                        source.container !== Number(BigInt(root) & 0xffffffffn) ||
                        !Number.isSafeInteger(entry.created_at) ||
                        entry.created_at <= 0 ||
                        typeof entry.config_fingerprint !== 'string' ||
                        !entry.config_fingerprint
                    )
                        continue
                    // registerPlayableEnemies allocates a fresh durable container
                    // for a new activation; reconnecting the same entry reuses it.
                    sourceScope = playableEnemyScope(key, source, entry)
                    sourceTime = entry.created_at * 1000
                    sourceKind = 'playable'
                    break
                }
            }
            if (!sourceScope) return definition
            activateCombatGroup(c.state, {
                root,
                scopeKey: sourceScope,
                packIds,
                active: current?.active ?? true,
                activatedAtMs: sourceTime,
                adoptExisting: !current,
                sourceKind,
            })
            preparedGroups.add(root)
            if (current !== battle.enemyActivations?.[root]) fixedSpawns.clear()
            definition = enemyDefinition(c.tables, c.state, id, fixedSpawns)
            return definition
        }
        const update = (id, values, source, applyHp = true, hurt, sourceDefinition, friendlyTarget) => {
            if (id === '0') return
            const transform = changePlayerTransformHp(
                c.tables,
                c.state,
                battle,
                id,
                applyHp ? values.delta : undefined,
                c.now,
            )
            if (transform) {
                changed.set(id, transform)
                return
            }
            if (c.sharedBattle?.spawned(id)) {
                if (applyHp) {
                    const value = c.sharedBattle.updateSpawned(id, values, source)
                    if (value) changed.set(id, value)
                }
                return
            }
            if (friendlyTarget && values.delta !== undefined) {
                changed.set(
                    id,
                    changeFriendlyPetHealth(
                        c,
                        friendlyTarget,
                        applyHp ? values.delta : 0,
                        hurt,
                        stats && applyHp ? (delta) => stats.friendly(id, source, delta, sourceDefinition) : undefined,
                    ),
                )
                return
            }
            const abyssPet = values.delta !== undefined && updateAbyssPetHealth(c, id, values.delta, hurt)
            if (abyssPet) {
                changed.set(id, abyssPet)
                return
            }
            const arena = battle.npcDuel
            if (arena && (arena.actors[id] || arena.actors[source])) {
                if (!arena.actors[id]) return // Arena trainers are not damageable contestants.
                if (
                    c.state.multiCampaign?.arena_status !== 4 ||
                    arena.pause ||
                    arena.ai_control?.[0] === 1 ||
                    arena.ai_control?.[2] === 1
                )
                    return
            }
            const saved = energy.heroInfo(id)
            if (saved) {
                const previousHp = saved.hp
                // Ordinary hits cannot revive a fallen hero, even later in the
                // same batch. Keep the receipt and 10706 for the pending hit.
                if (values.delta !== undefined && previousHp > 0) {
                    if (!maximums.has(id)) maximums.set(id, limits(c, id))
                    saved.hp = Math.max(0, Math.min(maximums.get(id).hp, previousHp + values.delta))
                }
                if (applyHp && previousHp !== saved.hp)
                    stats?.friendly(id, source, saved.hp - previousHp, sourceDefinition)
                if (applyHp) observeNoDamageHeroLoss(id, previousHp, saved.hp)
                const healingKind = applyHp && characterHealingSource(hurt, previousHp, saved.hp)
                if (healingKind) {
                    characterHealingCounts ??= new Map()
                    characterHealingCounts.set(
                        healingKind,
                        (characterHealingCounts.get(healingKind) ?? 0n) + BigInt(saved.hp - previousHp),
                    )
                }
                saved.alive_state = c.sharedBattle?.heroAliveState(id, saved, previousHp) ?? (saved.hp > 0 ? 0 : 1)
                observeAcceptedHeroVitals(c.state, id, saved, 'accepted-10705-row', c.now)
                if (applyHp && hurt && previousHp > 0 && saved.hp === 0)
                    recordHeroDefeat(c, { heroId: id, definition: sourceDefinition, hurt, previousHp, hp: saved.hp })
                if (previousHp > 0 && saved.hp === 0) {
                    if (entrustRun && entrustRun.hero_deaths !== undefined) entrustRun.hero_deaths++
                    if (!c.sharedBattle && applyHp && hurt && (entrustRun || c.state.storyCampaign))
                        (fallenHeroes ??= new Set()).add(id)
                }
                changed.set(id, { uuid: id, hp: saved.hp, sp: saved.sp, alive_state: saved.alive_state, reason: 0 })
            } else {
                const definition = prepareEnemy(id)
                if (c.sharedBattle && definition) {
                    const info = c.sharedBattle.updateEnemy(id, values, source)
                    if (info) changed.set(id, info)
                    return
                }
                const previous = battle.entities[id] ?? { uuid: id }
                if (definition?.npc_duel && !battle.npcDuel.in_fight[id]) return
                const introRun = c.state.entrust?.run
                if (
                    materialStoryPending(introRun) &&
                    Number(BigInt(id) & 0xffffffffn) === introRun.materialStory.boss_id
                )
                    return
                if (definition && values.delta !== undefined) {
                    const hp = !applyHp
                        ? (previous.hp ?? definition.max_hp)
                        : previous.hp === 0
                          ? 0
                          : changeEnemyHp(definition, previous.hp ?? definition.max_hp, values.delta)
                    const value = {
                        ...previous,
                        ...definition,
                        ...values,
                        uuid: id,
                        hp,
                        sp: previous.sp ?? 0,
                        alive_state: hp > 0 ? 0 : 1,
                        updated_at: c.now,
                    }
                    const died = (previous.hp ?? definition.max_hp) > 0 && hp === 0
                    // Arena pets have their own kill ledger and corpse timer.
                    // They have no world group root or capture relations.
                    const unitDied = died && !definition.npc_duel
                    const lost = Math.max(0, (previous.hp ?? definition.max_hp) - hp)
                    const fromPlayer = lost > 0 && ownedDamageSource(source)
                    const pack =
                        unitDied || (fromPlayer && !definition.npc_duel)
                            ? c.tables.find('enemy_pack', definition.pack_id)
                            : undefined
                    const allied = !!pack && alliedCombatUnit(definition, pack)
                    const enemyDied = unitDied && !allied
                    const lethalBreak = unitDied ? observeServerBreakHurt(c, hurt, true) : undefined
                    if (
                        !cultScoreDirty &&
                        hp !== (previous.hp ?? definition.max_hp) &&
                        c.state.cultTrial?.map_id === c.state.world.map_id &&
                        c.state.cultTrial.object_ids.includes(definition.object_id) &&
                        [1, 2].includes(c.tables.find('enemy', definition.config_id)?.enemyType)
                    )
                        cultScoreDirty = true
                    if (died && source && source !== '0') value.final_blow_guid = source
                    // Defense objectives must stay dead for 2905, but their
                    // destruction is not a defeat, reward or damage credit.
                    if (unitDied) {
                        deadGroups.add(id)
                        let kill
                        if (enemyDied) {
                            if (hurt?.hp_change < 0 && fromPlayer) {
                                ;(ownedDeaths ??= new Set()).add(id)
                                recordWildDefeat(c, value)
                            }
                            recordTrackingDeath(c.tables, c.state, value, c.now)
                            kill = { definition, hurt, previousHp: previous.hp ?? definition.max_hp, hp }
                            // Break reads the live generation before the death is sealed.
                            recordBossBreakKill(c, { ...kill, ownedSource: fromPlayer })
                        }
                        recordCombatEnemyDeath(c.state, id, value)
                        if (kill) recordAcceptedHeroSkillKill(c, kill)
                    }
                    const ownedDamage = fromPlayer && !allied
                    if (ownedDamage && pack && !c.sharedBattle) {
                        // 9590 separates BOSS (1) from Elite (2). Only the
                        // accepted HP loss belongs to the player's total.
                        if (entrustRun) {
                            const boss = isDungeonBoss(c.tables, definition, pack)
                            if (boss)
                                entrustRun.boss_damage_total = String(
                                    BigInt(entrustRun.boss_damage_total ?? '0') + BigInt(lost),
                                )
                            stats?.damage(source, lost, boss)
                        }
                        const overlimit = overlimitDamageElement(c, hurt)
                        if (overlimit !== null)
                            overlimitCounts.set(overlimit, (overlimitCounts.get(overlimit) ?? 0n) + 1n)
                        playerDamage += BigInt(lost)
                        const characterKind = characterDamageSource(source)
                        if (characterKind) {
                            characterDamageCounts ??= new Map()
                            characterDamageCounts.set(
                                characterKind,
                                (characterDamageCounts.get(characterKind) ?? 0n) + BigInt(lost),
                            )
                        }
                        if (hurt?.hp_change < 0) {
                            effectiveDamagePeak = Math.max(effectiveDamagePeak, lost)
                            // The current signed field is ExpectedHpChange
                            // after HP locks, before truncation at zero HP.
                            // Positive values are healing, not abs damage.
                            const expected = hurt.real_damage
                            if (
                                Number.isInteger(expected) &&
                                expected >= -0x80000000 &&
                                expected < 0 &&
                                -expected >= lost
                            )
                                nativeDamagePeak = Math.max(nativeDamagePeak, -expected)
                        }
                    }
                    if (entrustRun && ownedDamage) {
                        entrustRun.damage_total = String(BigInt(entrustRun.damage_total ?? '0') + BigInt(lost))
                        entrustDamageChanged = true
                    }
                    boundedSet(battle.entities, id, value, 512)
                    rememberCombatEnemyPresentation(c.state, id, definition.pack_id)
                    if (definition.npc_duel) {
                        const notice = recordArenaHpStatistics(c, id, source, previous.hp ?? definition.max_hp, hp, {
                            hurt,
                            batchTime: r.base_time,
                        })
                        if (notice) (arenaKillNotices ??= []).push(notice)
                    }
                    if (enemyDied && recordGuidedKill(c.tables, c.state, value, c.now, (worldFinishes ??= new Map()))) {
                        if (c.sharedBattle) notifyActive(c)
                        else activeChanged = true
                    }
                    changed.set(id, {
                        uuid: id,
                        hp,
                        sp: value.sp,
                        alive_state: value.alive_state,
                        reason: 0,
                        ...(value.final_blow_guid ? { final_blow_guid: value.final_blow_guid } : {}),
                    })
                    return lethalBreak
                } else boundedSet(battle.entities, id, { ...previous, ...values, updated_at: c.now }, 512)
            }
        }
        for (let sourceIndex = 0; sourceIndex < rows.length; sourceIndex++) {
            const row = rows[sourceIndex]
            // Preserve original row positions for hurt receipts and raw wire
            // dictionary references; only preview-local rows were consumed.
            if (previewRows?.has(row)) continue
            const actors = [
                row.hurt_info?.from_id,
                row.hurt_info?.tar_id,
                row.element_info?.tar_id,
                row.element_info?.buff?.creator_id,
                row.attr_change?.uuid,
            ]
            // Only damage rows need prepareEnemy before their lifetime check.
            // For timed non-damage reports reject a retired target or creator
            // before changing the actor or notifying effect observers.
            const updateTime =
                !row.hurt_info && !c.sharedBattle && r.base_time && r.base_time !== '0'
                    ? (row.element_info?.verify_info?.op_time ?? r.base_time)
                    : undefined
            let foreign = false
            for (const id of actors)
                if (
                    id &&
                    (isRetiredTrialActor(c.state, id) ||
                        inactivePlayerTransform(c.tables, c.state, id) ||
                        (updateTime !== undefined && !combatEnemyReportIsCurrent(c.state, id, updateTime)))
                ) {
                    foreign = true
                    break
                }
            if (foreign) continue
            if (row.hurt_info) {
                const h = row.hurt_info
                const targetDefinition = prepareEnemy(h.tar_id),
                    sourceDefinition = prepareEnemy(h.from_id)
                const eventTime = h.verify_info?.op_time ?? r.base_time ?? '0'
                if (
                    !(c.sharedBattle
                        ? c.sharedBattle.isCurrent(h, eventTime)
                        : combatEnemyReportIsCurrent(c.state, h.tar_id, eventTime) &&
                          combatEnemyReportIsCurrent(c.state, h.from_id, eventTime))
                )
                    continue
                if (currentCaptureResult(c.state, h.from_id) || currentCaptureResult(c.state, h.tar_id)) continue
                if (h.tar_id !== '0') actor(c, h.tar_id)
                if (h.from_id !== '0') actor(c, h.from_id)
                if (!friendlyTargets.has(h.tar_id)) friendlyTargets.set(h.tar_id, friendlyPetTarget(c, h.tar_id))
                const targetHero = energy.heroInfo(h.tar_id),
                    targetFriendlyPet = friendlyTargets.get(h.tar_id),
                    targetAbyssPet = abyssPetVitals(c, h.tar_id),
                    targetTransform = currentServerTransform(c.tables, c.state, h.tar_id),
                    intro = c.state.entrust?.run,
                    introBarrier =
                        materialStoryPending(intro) &&
                        Number(BigInt(h.tar_id) & 0xffffffffn) === intro.materialStory.boss_id,
                    hitSp = introBarrier ? null : prepareHitSp(c, h, energy),
                    duplicate = c.sharedBattle
                        ? h.hp_change !== undefined &&
                          (targetHero || targetDefinition || c.sharedBattle.spawned(h.tar_id)?.vitals) &&
                          c.sharedBattle.duplicate(h, sourceIndex)
                        : battle.npcDuel
                          ? arenaHurtIsDuplicate(c, h)
                          : (h.hp_change !== undefined || h.delta_sp < 0 || hitSp || h.shield_chg?.length) &&
                            !introBarrier &&
                            (targetHero ||
                                targetFriendlyPet ||
                                targetAbyssPet ||
                                targetDefinition ||
                                targetTransform) &&
                            combatHurtIsDuplicate(c, h, r.base_time)
                if (duplicate) {
                    const hp =
                        targetHero?.hp ??
                        friendlyPetBattleInfo(c.state, h.tar_id)?.hp ??
                        targetAbyssPet?.hp ??
                        entity(h.tar_id)?.hp ??
                        c.sharedBattle?.spawned(h.tar_id)?.vitals?.hp
                    // The client removes its pending DamageIndex on the hurt
                    // ACK. A retry still needs authoritative HP, without a
                    // second HP/statistics/SP application.
                    if (hp !== undefined)
                        enemyHurts.push({
                            source: sourceIndex,
                            hp,
                            definition: c.sharedBattle ? null : targetDefinition,
                            sourceDefinition,
                            duplicate: true,
                        })
                    c.sharedBattle?.noteHurt(sourceIndex, h)
                    continue
                }
                if (h.from_sp !== undefined || h.tar_sp !== undefined || h.delta_sp !== undefined) {
                    const trace = (energyTrace ??= battle.energyTrace = battle.energyTrace?.slice() ?? [])
                    trace.push({
                        time: c.now,
                        from: h.from_id,
                        target: h.tar_id,
                        from_sp: h.from_sp,
                        tar_sp: h.tar_sp,
                        delta_sp: h.delta_sp,
                    })
                    if (trace.length > 24) trace.shift()
                }
                const storyBattle =
                    c.state.world.map_id === 104 &&
                    [1n, 5n].includes(BigInt(h.tar_id) >> 56n) &&
                    c.state.tasks.some((t) => t.task_id === 106002 && t.nodes.some((n) => n.node_id === 59))
                const heroBefore = storyBattle ? targetHero?.hp : undefined,
                    boss = entity(h.from_id),
                    prior = entity(h.tar_id)?.hp
                const damageRecord = arenaDamageRecord(c, h)
                if (pengpengHitCandidate(h)) {
                    continuousHits ??= pengpengHitObserver(c)
                    continuousHits.hit(h, targetDefinition, prior ?? targetDefinition?.max_hp)
                }
                if (youyouHeavyHitCandidate(h)) {
                    fireworkHits ??= youyouHeavyHitObserver(c)
                    fireworkHits.hit(h, targetDefinition, prior ?? targetDefinition?.max_hp)
                }
                const dummy =
                    damageRecord &&
                    arenaDamageElement(damageRecord.config_id)?.damageType ===
                        arenaNumericalConfig.constants.DamageType_Dummy
                const lethalBreak = update(
                    h.tar_id,
                    {
                        ...(h.hp_change !== undefined ? { delta: dummy ? 0 : h.hp_change } : {}),
                        ...(h.cur_hp !== undefined ? { reported_hp: h.cur_hp } : {}),
                    },
                    h.from_id,
                    !dummy,
                    h,
                    sourceDefinition,
                    targetFriendlyPet,
                )
                if (
                    h.shield_chg?.length &&
                    h.dmg_inc_id > 0 &&
                    !dummy &&
                    !introBarrier &&
                    !c.sharedBattle &&
                    !battle.npcDuel &&
                    (targetHero || targetFriendlyPet || targetAbyssPet || targetDefinition || targetTransform)
                )
                    shieldDraft = applyShieldDamage(battle, h, shieldDraft)
                reportSp(h.from_id, h.from_sp)
                const breakResult = lethalBreak ?? observeServerBreakHurt(c, h),
                    breakEdge = breakResult?.edge
                if (breakEdge) {
                    characterBreaks ??= nonoBreakObserver(c)
                    characterBreaks.edge(breakEdge)
                    dragonBreaks ??= abbyBreakObserver(c)
                    dragonBreaks.edge(breakEdge)
                }
                reportSp(h.tar_id, h.tar_sp, h.delta_sp)
                applySpRecovery(c, hitSp, energy)
                if (heroBefore !== undefined) {
                    const trace = (bossTrace ??= c.state.bossBattleTrace = c.state.bossBattleTrace?.slice() ?? [])
                    trace.push({
                        source: h.from_id,
                        source_config: boss?.config_id ?? null,
                        target: h.tar_id,
                        skill: h.skill_id ?? 0,
                        boss_hp: boss?.hp ?? null,
                        hero_before: heroBefore,
                        hp_change: h.hp_change ?? null,
                        client_hp: h.cur_hp ?? null,
                        server_hp: energy.heroInfo(h.tar_id)?.hp ?? null,
                        hp_locked: !!h.hpLocked,
                        cur_phase: h.cur_phase ?? null,
                        time: c.now,
                    })
                    if (trace.length > 32) trace.splice(0, trace.length - 32)
                }
                const enemy = entity(h.tar_id)
                if (enemy?.max_hp) recordBreakCombineDamage(c, h, Math.max(0, (prior ?? enemy.max_hp) - enemy.hp))
                if (enemy?.max_hp && enemy.hp <= Math.max(200, enemy.max_hp / 10)) {
                    const trace = (nearDeathTrace ??= battle.nearDeathReports = battle.nearDeathReports?.slice() ?? [])
                    trace.push({
                        target: h.tar_id,
                        source: h.from_id,
                        skill: h.skill_id ?? 0,
                        prior_hp: prior ?? enemy.max_hp,
                        hp_change: h.hp_change ?? null,
                        client_hp: h.cur_hp ?? null,
                        server_hp: enemy.hp,
                        hp_locked: !!h.hpLocked,
                        shield_cur: (h.shield_cur ?? []).map((x) => ({ id: x.id, val: x.val })),
                        shield_chg: (h.shield_chg ?? []).map((x) => ({ id: x.id, val: x.val })),
                        time: c.now,
                    })
                    if (trace.length > 48) trace.splice(0, trace.length - 48)
                }
                // Current DamageService only removes a target's predictive
                // DamageIndex on10706, not on10009 or the request ACK. Heroes
                // and abyss pets need the same accepted-hurt receipt as other
                // local actors, including vitals stored outside entities.
                const acceptedHp =
                    targetHero?.hp ??
                    (targetFriendlyPet || targetAbyssPet ? changed.get(h.tar_id)?.hp : undefined) ??
                    targetAbyssPet?.hp ??
                    (targetFriendlyPet ? friendlyPetBattleInfo(c.state, h.tar_id)?.hp : undefined) ??
                    enemy?.hp
                if (acceptedHp !== undefined)
                    enemyHurts.push({
                        source: sourceIndex,
                        hp: acceptedHp,
                        breakChange: breakResult?.change,
                        definition: c.sharedBattle ? null : targetDefinition,
                        sourceDefinition,
                        transition:
                            targetDefinition?.hp_phases &&
                            enemyHpView(targetDefinition, prior ?? targetDefinition.max_hp).phase !==
                                enemyHpView(targetDefinition, acceptedHp).phase,
                    })
                c.sharedBattle?.noteHurt(sourceIndex, h)
            }
            if (row.attr_change) {
                const a = row.attr_change
                if (currentCaptureResult(c.state, a.uuid)) continue
                actor(c, a.uuid)
                ensure((a.attrButeInfos ?? []).length <= 256, 'Too many attribute changes')
                if (c.sharedBattle?.attributes(a)) continue
                recordArenaPropertyChange(c, a)
                if (!battle.npcDuel && !c.sharedBattle) observeBreakProperties(c, a)
                boundedSet(
                    battle.entities,
                    a.uuid,
                    {
                        ...battle.entities[a.uuid],
                        uuid: a.uuid,
                        reported_attributes: a.attrButeInfos ?? [],
                        updated_at: c.now,
                    },
                    512,
                )
            }
            if (row.element_info) {
                const original = row.element_info
                // BuffOpe_Chg is an absolute layer snapshot. The current
                // receiver calls get_layer(), whose omitted uint value is0;
                // merging an absent field must not retain the old layer.
                if (original.op === 3) ensure(original.buff, 'Missing element layer state', ErrorCode.InvalidArgument)
                const e =
                    original.op === 3
                        ? { ...original, buff: { ...original.buff, layer: original.buff.layer ?? 0 } }
                        : original
                if (e.op === 3)
                    ensure(
                        Number.isInteger(e.buff.layer) && e.buff.layer >= 0 && e.buff.layer <= 0xffffffff,
                        'Invalid absolute element layer count',
                        ErrorCode.GameConfig,
                    )
                if (currentCaptureResult(c.state, e.tar_id) || currentCaptureResult(c.state, e.buff?.creator_id))
                    continue
                if (e.tar_id !== '0') {
                    // Only the first row of a group can activate it.
                    const root = combatEnemyRoot(e.tar_id)
                    if (c.sharedBattle || (root && !preparedGroups.has(root))) prepareEnemy(e.tar_id)
                    actor(c, e.tar_id)
                }
                // Current1.0 BuffService emits1..9 plus AddRemoteElement10.
                // BornElement11/RemoteDel12 have no recovered sender or receiver
                // branch; enum names alone do not define an executable action.
                ensure(Number.isInteger(e.op) && e.op >= 1 && e.op <= 12, 'Unknown element operation')
                ensure(
                    e.op <= 10,
                    'Current element operation has no supported execution path',
                    ErrorCode.FunctionClosed,
                )
                const id = e.uniqueId,
                    priorTeachingElement = effectRecord(battle, id)
                // FreeElementByUniqueID/ChangeElementNumberLayers operate on
                // the target entity's element system, not a global GUID bag.
                ensure(
                    !priorTeachingElement || priorTeachingElement.tar_id === e.tar_id,
                    'Element belongs to another combat target',
                )
                // Arena ledgers only exist inside a kibo duel.
                const arena = c.state.combat.npcDuel
                if (arena) recordArenaSpElement(c, e)
                if (e.op === 2) writeEffect(battle, id, undefined, effectCursor)
                else if ([1, 7, 10].includes(e.op)) {
                    ensure(id !== '0' && e.buff, 'Missing element data')
                    const effect = { ...e, updated_at: c.now }
                    markBreakDelay(c, effect)
                    writeEffect(battle, id, effect, effectCursor)
                    if (arena && e.op === 1 && e.verify_info?.source_type === 13) recordArenaStageRoot(c, e)
                } else if (priorTeachingElement) {
                    const prev = priorTeachingElement
                    writeEffect(
                        battle,
                        id,
                        { ...prev, ...e, buff: { ...prev.buff, ...e.buff }, updated_at: c.now },
                        effectCursor,
                    )
                }
                if (arena) recordArenaControlEvent(c, e)
                if (bossRageCandidate(e)) recordBossRage(c, e, priorTeachingElement, r.base_time)
                fireworkHits?.element(e, priorTeachingElement)
                if (arena) {
                    recordArenaElementOrigin(c, e)
                    recordArenaDamageElement(c, e)
                    recordArenaGuideCost(c, e)
                }
                if (rubyConsumption || e.buff?.cfg_id === 103002049 || c.state.combat.rubyConsumeRuntime) {
                    rubyConsumption ??= rubyConsumeObserver(c)
                    rubyConsumption.element(e, priorTeachingElement)
                }
                if (morwynConsumption || morwynConsumeCandidate(e) || c.state.combat.morwynConsumeRuntime?.pending) {
                    morwynConsumption ??= morwynConsumeObserver(c)
                    morwynConsumption.element(e, priorTeachingElement)
                }
                if (copiedMarks || starbornCopyCandidate(e) || c.state.combat.starbornCopyRuntime?.pending) {
                    copiedMarks ??= starbornCopyObserver(c)
                    copiedMarks.element(e, priorTeachingElement)
                }
                if (arena) observeNpcWeatherExecution(c, e)
                observeTeachingElement(c, e, priorTeachingElement)
                observeServerBreakElement(c, e, priorTeachingElement)
                applySpRecovery(c, prepareDirectSp(c, e, energy), energy)
                if (xiaoyuBuffAddCandidate(e)) {
                    effectAcquisitions ??= xiaoyuBuffObserver(c)
                    effectAcquisitions.element(e, priorTeachingElement)
                }
                if (metsaPickupCandidate(e)) {
                    seedContacts ??= metsaPickupObserver(c)
                    seedContacts.element(e, priorTeachingElement)
                }
                if (faridahPursuitCandidate(e)) {
                    pursuitExecutions ??= faridahPursuitObserver(c)
                    pursuitExecutions.element(e)
                }
                if (lilyGuardCandidate(e)) {
                    automaticGuards ??= lilyGuardObserver(c)
                    automaticGuards.element(e)
                }
                if (mapleSecondStageCandidate(e)) {
                    secondStages ??= mapleSecondStageObserver(c)
                    secondStages.element(e)
                }
            }
        }
        battle.report_count++
        const receivedBase = u64(r.base_time)
        if (battle.last_base_time === undefined || BigInt(receivedBase) > BigInt(battle.last_base_time))
            battle.last_base_time = receivedBase
        // Primitive copy-on-write state survives scene exits that deliberately
        // delete combat, while a failed deferred/encoded report rolls it back.
        if (
            c.state.combatReportHighWaterMs === undefined ||
            BigInt(receivedBase) > BigInt(c.state.combatReportHighWaterMs)
        )
            c.state.combatReportHighWaterMs = receivedBase
        // Preserve row order across phase edges:10010 resets phase HP and
        // pending indexes. An older10706 must never overwrite a newer phase.
        const phased = new Set(),
            solo = !c.sharedBattle && !battle.npcDuel
        let crossed
        for (const hit of enemyHurts) {
            if (!hit.definition?.hp_phases) continue
            const id = rows[hit.source].hurt_info.tar_id
            phased.add(id)
            if (hit.transition) (crossed ??= new Set()).add(id)
        }
        // 10706 snapshots are final for the batch. Do not send the next
        // bar's HP to a client that has not yet processed its 10010.
        const sourceHealth = (id, definition) => {
            if (!id || id === '0' || crossed?.has(id)) return
            const current = changed.get(id)?.hp
            if (definition) {
                const value = current ?? entity(id)?.hp ?? definition.max_hp
                return enemyHpView(definition, value).hp
            }
            if (current !== undefined) return current
            const hero = energy.heroInfo(id)
            if (hero) return hero.hp
            const pet = energy.specs.get(id)
            if (pet?.kind === 'pet') {
                return (
                    abyssPetVitals(c, id)?.hp ??
                    friendlyPetBattleInfo(c.state, id)?.hp ??
                    entity(id)?.hp ??
                    pet.maxHp ??
                    friendlyPetTarget(c, id)?.max_hp
                )
            }
            return currentServerTransform(c.tables, c.state, id)?.hp
        }
        const ordinary = [...changed.values()].filter((info) => !phased.has(info.uuid))
        if (ordinary.length) pushEnemyBattleInfo(c, { infos: ordinary })
        let notifications = []
        const flush = () => {
            if (!notifications.length) return
            c.push('SCProtoBattleInfoReduceNtf', {
                uint64_dic: solo ? hurtDictionary(r.uint64_dic, notifications) : (r.uint64_dic ?? []),
                base_time: r.base_time ?? '0',
                battle_info: notifications,
            })
            notifications = []
        }
        for (const {
            source,
            hp: rowHp,
            definition,
            sourceDefinition,
            transition,
            duplicate,
            breakChange,
        } of enemyHurts) {
            const hurt = rows[source].hurt_info,
                hp = definition?.npc_duel
                    ? (entity(hurt.tar_id)?.hp ?? rowHp)
                    : solo && !crossed?.has(hurt.tar_id)
                      ? (changed.get(hurt.tar_id)?.hp ?? rowHp)
                      : rowHp,
                view = enemyHpView(definition, hp),
                accepted = acceptedHurtNotification(r.battle_info[source].hurt_info, hurt, view.hp, currentSp)
            if (solo) {
                // One server-computed delta per accepted hit, never the
                // client's estimate or a second delta for a retry.
                if (breakChange) accepted.change_break_val = breakChange
                else delete accepted.change_break_val
                const fromHp = hurt.from_id === hurt.tar_id ? view.hp : sourceHealth(hurt.from_id, sourceDefinition)
                // from_hp is signed and optional. Never echo a client estimate.
                if (Number.isSafeInteger(fromHp) && fromHp >= 0 && fromHp <= 0x7fffffff) accepted.from_hp = fromHp
                else delete accepted.from_hp
            }
            // A bar transition resets the client's pending damage indexes.
            // Otherwise one final status per actor precedes the batched ACKs.
            const ordered = definition?.hp_phases && (!solo || crossed?.has(hurt.tar_id))
            if (ordered) flush()
            if (definition?.hp_phases && (ordered || phased.delete(hurt.tar_id))) {
                pushEnemyBattleInfo(
                    c,
                    {
                        infos: [
                            {
                                uuid: hurt.tar_id,
                                hp,
                                sp: currentSp(hurt.tar_id) ?? 0,
                                alive_state: hp > 0 ? 0 : 1,
                                reason: 0,
                                ...(hp === 0 && entity(hurt.tar_id)?.final_blow_guid
                                    ? { final_blow_guid: entity(hurt.tar_id).final_blow_guid }
                                    : {}),
                            },
                        ],
                    },
                    { transitions: transition && !duplicate ? new Map([[hurt.tar_id, hurt.from_id]]) : undefined },
                )
            }
            if (view.phase !== undefined) accepted.cur_phase = view.phase
            notifications.push({ hurt_info: accepted })
            if (ordered) flush()
        }
        const deferArenaHurt = !c.sharedBattle && battle.npcDuel?.map_id === c.state.world.map_id
        if (!deferArenaHurt) flush()
        if (c.sharedBattle) return
        recordPlayerDamageReport(c, playerDamage)
        effectAcquisitions?.finish()
        seedContacts?.finish()
        pursuitExecutions?.finish()
        automaticGuards?.finish()
        secondStages?.finish()
        if (rubyConsumption?.finish()) notifyConditionAchievements(c, 'ruby-consume')
        if (morwynConsumption?.finish()) notifyConditionAchievements(c, 'morwyn-consume')
        copiedMarks?.finish()
        characterBreaks?.finish()
        dragonBreaks?.finish()
        continuousHits?.finish()
        fireworkHits?.finish()
        if (characterHealingCounts)
            for (const program of characterHealingPrograms)
                if (characterHealingCounts.has(program.condition))
                    program.record(c, characterHealingCounts.get(program.condition))
        if (characterDamageCounts)
            for (const program of characterDamagePrograms)
                if (characterDamageCounts.has(program.condition))
                    program.record(c, characterDamageCounts.get(program.condition))
        recordOverlimitDamageReport(c, overlimitCounts)
        recordDamagePeakReport(c, { effective: effectiveDamagePeak, native: nativeDamagePeak })
        const arenaDeaths = recordNpcArenaDeaths(c)
        if (arenaKillNotices) for (const notice of arenaKillNotices) c.push('CSProtoKiboDuelKillEvent', notice)
        // Current arena order: authoritative HP, score, kill notice, hurt ACK.
        if (deferArenaHurt) flush()
        if (arenaDeaths) stopArenaCastsOnWipe(c)
        if (arenaKillsBefore !== c.state.combat.npcDuel?.accepted_kill_events && recordNpcFastKill(c))
            notifyConditionAchievements(c, 'npc-fast-kill')
        settleNoDamageBossDeaths(c, deadGroups)
        if (ownedDeaths)
            settleLowHpBossDeaths(c, ownedDeaths, (id) => {
                if (!maximums.has(id)) maximums.set(id, limits(c, id))
                return maximums.get(id)
            })
        publishArenaStatistics(c)
        c.rebornDoors?.settle(c, ownedDeaths)
        settleWorldEnemyKills(c, ownedDeaths)
        if (worldFinishes) for (const { source, id } of worldFinishes.values()) publishWorldEnemyFinish(c, source, id)
        publishMassKiboProgress(c)
        publishArenaSp(c)
        for (const id of deadGroups) finishEnemyGroupRelations(c, id)
        if (deadGroups.size) pruneInactiveCampaignRelations(c)
        if (deadGroups.size || cultScoreDirty) advanceCultTrialCombat(c, ownedDeaths, deadGroups)
        if (abyssPlan) advanceAbyssCombat(c, deadGroups, abyssPlan)
        const advanced = advanceEntrustCombat(c, deadGroups, ownedDeaths)
        // Coalesce kill, level and victory progress, including upgrades after
        // the daily kill counter has already reached its cap.
        if (activeChanged || c.battleActiveChanged || (advanced && entrustRun?.battle_complete)) notifyActive(c)
        // A destroyed objective takes priority over a simultaneous final wave.
        if (deadGroups.size && c.state.storyCampaign && settleStoryCampaignDefeat(c, { deaths: deadGroups })) return
        if (c.state.storyCampaign && !settleStoryCampaignScene(c) && deadGroups.size)
            syncStoryCampaignDeaths(c, deadGroups)
        // Damage confirmations must reach the client before the failure UI.
        // Keep the existing victory path for a terminal wave already settled.
        if (fallenHeroes && c.state.storyCampaign) {
            settleStoryCampaignDefeat(c, { fallen: fallenHeroes })
        } else if (fallenHeroes && soloFormationDefeated(c, entrustRun, fallenHeroes)) {
            entrustRun.status = 4
            finishCampaignBattle(c, entrustRun)
            syncEntrust({ ...c, pushBefore: c.push }, entrustRun)
            return
        }
        if (entrustDamageChanged && entrustRun.last_damage_sync_at !== c.now) {
            entrustRun.last_damage_sync_at = c.now
            c.push('SCProtoMultiCampaignPlayerDmgInfoSync', entrustDamageSnapshot(c.state, c.id))
        }
    }
    on('BattleInfoReduce', (c, r) => {
        const cult = c.state.cultTrial
        if (cult && cult.map_id === c.state.world.map_id && (cult.status === 4 || expireCultTrialRequest(c))) return {}
        const story = c.state.storyCampaign
        if (
            story?.map_id === c.state.world.map_id &&
            (story.status === 4 || (story.wave_deadline_ms && expireStoryWaveRequest(c)))
        )
            return {}
        if (c.state.sharedTeamRun && c.state.entrust?.run?.map_id === c.state.world.map_id)
            return c.sharedTeamRuns.reduceBattle(c, r, reduceBattleInfo)
        const run = c.state.entrust?.run
        if (run && run.map_id === c.state.world.map_id) {
            if (run.status === 4) return {}
            if (expireSoloCampaign(c.tables, c.state, campaignReceiptMillis(c))) {
                syncEntrust(c, run)
                return {}
            }
        }
        // All consumers in this report see the same activation guards.
        c.fixedSpawns = c.battleResident?.spawns ?? new Map()
        try {
            return reduceBattleInfo(c, r)
        } finally {
            c.fixedSpawns = undefined
        }
    })
    on('RequestHeroElement', (c, r) => {
        const ids = (r.u64s ?? []).map(u64)
        ensure(ids.length <= 256, 'Too many element targets', ErrorCode.InvalidArgument)
        if (!ids.length) {
            c.push('CSProtoElementSync', { add_elements: [], del_elements: [], force_flush_agent: '0', reason: 0 })
            return
        }
        const preview = cultPreviewRoster(c),
            previewIds = new Set([...(preview?.heroes ?? []), ...(preview?.pets ?? [])].map((actor) => actor.guid)),
            activeIds = ids.filter((id) => !previewIds.has(String(id)) && !isRetiredTrialActor(c.state, id))
        if (!activeIds.length && !ids.some((id) => previewIds.has(id))) {
            for (const id of new Set(ids))
                c.push('CSProtoElementSync', { add_elements: [], del_elements: [], force_flush_agent: id, reason: 0 })
            return
        }
        const shared = c.state.sharedTeamRun ? c.sharedTeamRuns.elementQuery(c, ids) : null,
            selected = shared?.own ?? new Set(activeIds.map((id) => actor(c, id))),
            battle = c.state.combat?.map_id === c.state.world.map_id ? c.state.combat : { elements: {} }
        refreshHeroGradeElements(c, new Set([...selected, ...ids.filter((id) => previewIds.has(String(id)))]), battle)
        publishReadyChargeCooldowns(c, selected)
        if (shared?.remote.length) c.push('SCProtoBattleInfoReduceNtf', elementReplayPacket(shared.remote))
    })
    on('SkillEffectDone', (c, r) => {
        const id = actor(c, r.uuid)
        ensure(Number.isInteger(r.skill_id) && r.skill_id > 0, 'Invalid completed skill')
        const battle = combatState(c.state, c.now)
        battle.skillEffects ??= {}
        boundedSet(
            battle.skillEffects,
            id + ':' + r.skill_id,
            { uuid: id, skill_id: r.skill_id, updated_at: c.now },
            256,
        )
    })
    on('ShieldInfo', (c, r) => syncShield(c, actor(c, r.uuid), r.shield ?? []))
    on('ShieldInfoDel', (c, r) => removeShields(c, actor(c, r.uuid), r.shield_id ?? []))
    on('PerfectDefense', (c, r) => {
        const defender = actor(c, r.uuid),
            target = actor(c, r.target_uuid),
            battle = combatState(c.state, c.now)
        const definition = enemyDefinition(c.tables, c.state, target)
        ensure(definition || battle.entities[target], 'Unknown defense target')
        battle.perfectDefenses ??= {}
        boundedSet(battle.perfectDefenses, defender + ':' + target, { defender, target, time: c.now }, 128)
        if (recordAcceptedParry(c, { defender, target, definition })) notifyConditionAchievements(c, 'parry-success')
    })
    for (const [name, phase, notification] of [
        ['CombineAttackBegin', 'begin', 'SCProtoCombineAttackBeginNtf'],
        ['CombineAttackEnd', 'end', 'SCProtoCombineAttackEndNtf'],
    ])
        on(name, (c, r) => {
            const attackId = actor(c, r.attack_id),
                targetId = actor(c, r.target_id),
                battle = combatState(c.state, c.now)
            ensure(
                enemyDefinition(c.tables, c.state, targetId) || battle.entities[targetId],
                'Unknown combine-attack target',
            )
            battle.combineAttacks ??= {}
            const key = attackId + ':' + targetId,
                previous = battle.combineAttacks[key] ?? { attack_id: attackId, target_id: targetId }
            boundedSet(battle.combineAttacks, key, { ...previous, [phase + '_at']: c.now }, 128)
            if (phase === 'end') endJointStrike(c, attackId, targetId)
            c.broadcast({ kind: 'map', map: c.state.world.map_id, sender: c.id }, notification, {
                attack_id: attackId,
                target_id: targetId,
            })
            if (phase === 'begin') return { u32: 0 }
        })
}
