import { campaignReceiptMillis } from '../solo-campaign-time.js'
import { duelTrials, tableLessonGroup } from '../duel-trials.js'
import { heroView, petView } from '../roster-draft.js'
import { actorReader, findActor } from '../roster-index.js'
import { pushSceneMode } from '../scene-mode.js'
import { cancelArenaSummonPresentation } from '../npc-arena-summon-presentation.js'
import { startCultTrialBattle } from '../cult-trial.js'
import { ErrorCode } from '../error-codes.js'
import { arenaFirstCardInfo } from '../npc-kibo-card.js'
import { arenaMillis } from '../npc-kibo-time.js'
import { registerNpcArenaResults } from '../npc-kibo-result.js'
import { duelProgressSnapshot, duelRecordSnapshot, requireNpcDuelUnlocked } from '../kibo-duel-progress.js'
import { KIBO_LOCKED_SLOT, duelPresetSnapshotGroups, registerDuelPresetEditing } from '../kibo-duel-presets.js'
import { clearArenaStageBuffs } from '../npc-kibo-stage-buffs.js'
import {
    initializeNpcDuelBattle,
    arenaPoint,
    syncNpcArenaEntities,
    registerNpcArenaSummons,
    setArenaInFight,
    startNpcArenaRound,
    retireNpcArenaActors,
} from '../npc-kibo-battle.js'
import { arenaPetAttributes } from '../kibo-arena-attributes.js'
import {
    arenaRosterAttributes,
    arenaTrialSource,
    npcTrainerGuid,
    selectedArenaGroup,
    validateNpcDuelFormation,
    npcDuelEntry,
} from '../npc-kibo-duel.js'
import { ensure } from './common.js'
import { rememberMap, worldSync, publishDungeonMapQuit, WORLD_MAP_CMD_ENTER } from './world.js'
import { heroModules, syncBattle, syncDungeonReturnBattle } from '../battle.js'
import { snapshotDungeonParty, restoreDungeonParty } from '../dungeon-party-return.js'
import {
    arenaTrainer,
    prepareArenaTrainer,
    clearArenaTrialTrainer,
    expireArenaTrialTrainer,
    arenaTrainerInfo,
    arenaTrainerVitals,
} from '../npc-kibo-trainer.js'
import { trialPayload } from './trial-groups.js'
import { currentMapMember } from '../current-map-member.js'
import { petData, petGrade } from '../pets.js'
import { ensureEntrustSceneObjects } from '../entrust.js'
import { storyCampaignSnapshot } from '../story-campaign.js'
import { syncStoryCampaignEnemies } from './story-campaign.js'
import { exitEntrust, syncEntrust, startMaterialDungeon, restartMaterialDungeon } from './entrust.js'
import { acknowledgeAbyssSceneLoaded } from '../abyss-scene.js'
import { publishAbyssClock } from '../abyss-clock.js'
import { publishNpcArenaClock, npcArenaDeadlineSeconds } from '../npc-kibo-campaign-clock.js'
import { publishAbyssEnemyPresence } from '../abyss-presence.js'
import { publishAbyssIntro } from '../abyss-intro.js'

const ids = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
function duelSkillLimit(row) {
    ensure(
        Number.isSafeInteger(row.skillNumber) && row.skillNumber >= 0,
        'Invalid duel skill count',
        ErrorCode.GameConfig,
    )
    return row.skillNumber
}
const duelSkills = (row) =>
    ids(row.skillList)
        .slice(0, duelSkillLimit(row))
        .map((skill_id, i) => ({ skill_id, skill_lv: 1, skill_slot: 701 + i, type: 1 }))
export const lockedDuelSlot = KIBO_LOCKED_SLOT
const arenaLockedSlot = 0
// CBT3 ClientReadyTask.OnStart reports9596 after the arena scene loads.
// 9509 is used by other dungeon flows and is not sent by this NPC route.
// Keep both callbacks idempotent;9602 still waits for all pet entities.
export function syncLoadedNpcArena(c) {
    const info = c.state.multiCampaign
    if (!info || info.map_id !== c.state.world.map_id || !c.state.combat?.npcDuel) return
    if (c.state.combat.npcDuel.entities_sent) return
    info.status = 3
    const { duel_id, arena_status, formation_slot, ...wire } = info
    c.pushBefore('CSProtoCurMultiCampaignInfoSync', wire)
    // Keep the loaded-proxy mode refresh before the first actor batch.
    pushSceneMode({ ...c, push: c.pushBefore })
    syncNpcArenaEntities(c, arenaAttributePayload(c.tables, c.state))
    c.state.combat.npcDuel = { ...c.state.combat.npcDuel, entities_sent: true }
}
function arenaPetGuid(state, entry) {
    const id = String(entry.id ?? '0')
    if (id === '0') return '0'
    return entry.is_trial ? ((9n << 56n) | (BigInt(id) << 32n) | BigInt(state.player.basic_info.id)).toString() : id
}
function normalizeArenaPets(entries) {
    return entries.map((entry, index) => ({
        guid: entry.is_trial && entry.id !== '0' ? arenaTrialSource(index + 1) : String(entry.id ?? '0'),
        is_trial: !!entry.is_trial,
        id: String(entry.id ?? '0'),
    }))
}
export function repairPendingDuelEntry(state, now = Math.floor(Date.now() / 1000), tables) {
    expireArenaTrialTrainer(state)
    const info = state.multiCampaign
    if (!info || state.world.map_id !== info.map_id) return false
    const run = state.combat?.npcDuel
    if (
        run?.version === 1 &&
        info.arena_status &&
        run.start_time === info.start_time &&
        run.map_id === info.map_id &&
        (info.arena_status !== 4 || run.energy)
    ) {
        if (run.result) return false
        // Re-enter through the original NPC preparation UI after login. The
        // original Lua page keeps its own level cache and guide FSM; a server
        // runtime snapshot cannot initialize either on a cold in-arena login.
        if (tables) npcDuelEntry(tables, info.duel_id)
        return leaveSavedNpcArena(state, now, tables)
    }
    if (
        info.status === 2 &&
        info.arena_status &&
        (!Number.isFinite(Number(now)) || Number(now) - Number(info.start_time) < 60)
    )
        return false
    return leaveSavedNpcArena(state, now, tables)
}
function leaveSavedNpcArena(state, now, tables) {
    const party = state.combat?.npcDuel?.return_party
    const previous = state.worldHistory?.pop()
    if (!previous) return false
    Object.assign(state.world, previous)
    retireNpcArenaActors(state)
    delete state.world.pause
    delete state.multiCampaign
    delete state.combat
    clearArenaTrialTrainer(state)
    if (tables && party) restoreDungeonParty({ state, tables, now, push: () => {} }, party)
    delete state.kiboDuelLoadingCompleteAt
    delete state.kiboDuelFirstGuid
    delete state.kiboDuelFirstConfirmedAt
    return true
}
// The corpse timer already withdrew retired pets. Never delete the
// trainer's control or emit removals for a scene that was not loaded.
function withdrawNpcArena(run, push) {
    if (!run.entities_sent) return
    const pets = []
    for (const agent_uid of Object.keys(run.actors)) if (!run.aoi_retired?.[agent_uid]) pets.push({ agent_uid })
    if (pets.length) push('SCProtoBatchControlOwnerChangeNtf', { del_data: pets })
    push('SCProtoBatchObjDisappearNtf', { obj: [{ agent_uid: npcTrainerGuid(run) }, ...pets] })
}
// The arena uses the permanent trainer's UUID, but its bar belongs to the
// match only. Restore the real actor after releasing the outgoing proxy.
function restoreTrainerBar(state, run, push) {
    const guid = run.trainer_guid
    const hero = findActor(heroView(state), guid)
    if (!hero || hero.trail || hero.type === 2) return
    const row = state.player.heros_info.battle_infos.find((info) => info.hero_id === guid)
    if (!row) return
    push('CSProtoObjBattleInfoSync', {
        infos: [{ uuid: guid, hp: row.hp, sp: row.sp, alive_state: row.alive_state, reason: 0 }],
    })
}
export function ensureArenaFormationManager(state) {
    const managers = (state.player.group_mgrs ??= [])
    let arena = managers.find((m) => m.type === 6)
    if (!arena) {
        arena = { type: 6, cur_group: 1, last_group: 1, src: 0, groups: [] }
        managers.push(arena)
    }
    arena.groups ??= []
    if (arena.cur_group == null) arena.cur_group = 1
    return arena
}
export function prepareArenaLogin(tables, state, protocol) {
    const arena = ensureArenaFormationManager(state)
    if (state.combat?.npcDuel) return
    for (const slot of [arenaLockedSlot, lockedDuelSlot]) {
        const saved = state.kiboDuelGroups?.[slot]
        if (!saved) continue
        const group = tableLessonGroup(tables, saved)
        if (group === saved) continue
        state.kiboDuelGroups[slot] = group
        saveArenaGroup(arena, protocol, group, state)
    }
}
export function kiboDuelSnapshot(state, tables) {
    return {
        use_slot: state.kiboDuelSlot ?? 1,
        groups: tables ? duelPresetSnapshotGroups(tables, state) : Object.values(state.kiboDuelGroups ?? {}),
        records: duelRecordSnapshot(state),
        ...(tables ? duelProgressSnapshot(tables, state) : { area_infos: Object.values(state.kiboDuelAreas ?? {}) }),
    }
}
function lockedFormation(tables, state, row, trials) {
    const selected = Array.from(trials.keys(), (id) => ({ is_trial: true, id: String(id) }))
    const usedConfigs = new Set(Array.from(trials.values(), (trial) => trial.trialPet))
    const lockList = ids(row.kiboLockList)
    const owned = new Map()
    if (lockList.length) for (const pet of petView(state)) if (!owned.has(pet.config_id)) owned.set(pet.config_id, pet)
    for (const configId of lockList) {
        if (selected.length >= 8) break
        if (usedConfigs.has(configId)) continue
        const pet = owned.get(configId)
        if (!pet) continue
        selected.push({ is_trial: false, id: String(pet.guid) })
        usedConfigs.add(configId)
    }
    // kiboLock enables a fixed prefix. The client compares the one-based
    // position to index, which includes owned picks but not empty padding.
    const index = row.kiboLock ? selected.length : 0
    while (selected.length < 8) selected.push({ is_trial: false, id: '0' })
    const heroConfig = Number(
        tables
            .get('game')
            .find(
                (g) =>
                    g.title === (state.player.basic_info.sex === 1 ? 'AVATAR_HERO_ID_MALE' : 'AVATAR_HERO_ID_FEMALE'),
            )?.value,
    )
    const hero = row.trialRole
        ? String(arenaTrainer(tables, state, row).conf_id)
        : (state.player.heros_info.heros.find((h) => h.conf_id === heroConfig)?.guid ?? '0')
    const hero_skills = duelSkills(row)
    return {
        slot: lockedDuelSlot,
        pet_guids: normalizeArenaPets(selected),
        hero,
        hero_skills,
        duel_id: row.id,
        index,
    }
}

function preparedFormation(row, slot, saved, initial) {
    // 10751 starts a new locked challenge selection. 11701 edits only
    // the current selection; it must not supply the next challenge's slots.
    if (row.kiboLock || row.levelType === 2 || saved?.duel_id !== row.id || saved.pet_guids?.length !== 8)
        return { ...initial, slot }
    return {
        ...saved,
        index: initial.index,
        pet_guids: normalizeArenaPets(saved.pet_guids),
        hero_skills: saved.hero_skills?.length ? saved.hero_skills.slice(0, row.skillNumber) : initial.hero_skills,
    }
}
export function arenaAttributePayload(tables, state, trainerModules) {
    const group = selectedArenaGroup(state) ?? state.kiboDuelGroups?.[arenaLockedSlot]
    ensure(group?.pet_guids?.length === 8, 'Arena formation unavailable')
    const duel = tables.find('kibo_duel', state.multiCampaign?.duel_id ?? group.duel_id)
    const hero = arenaTrainer(tables, state, duel, group)
    const trials = duelTrials(tables, duel, group.pet_guids)
    const infos = []
    const owned = actorReader(petView(state))
    for (const entry of group.pet_guids) {
        if (entry.id === '0') continue
        let profile
        if (entry.is_trial) {
            const trial = trials.get(Number(entry.id))
            ensure(trial, 'Trial pet configuration unavailable', ErrorCode.TrialPetNotExist)
            // A configured trial is not the player's matching owned instance.
            // The arena roster carries its species/level and intrinsic skills;
            // permanent DNA, aptitude and appearance never leak into it.
            profile = { guid: entry.guid, config_id: trial.trialPet, lv: trial.trialPetLevel }
        } else profile = owned(entry.id)
        ensure(profile, 'Arena pet unavailable')
        const attributes = arenaPetAttributes(tables, profile.config_id, profile.lv, entry.is_trial ? null : profile)
        infos.push({
            pet_guid: entry,
            attrs: attributes.attrs,
            skills: attributes.skills,
            pet_conf_id: profile.config_id,
            pet_lv: profile.lv,
            pet_color: profile.color ?? 0,
            colorful: profile.colorful ?? 0,
            special: profile.special ?? 0,
        })
    }
    return {
        infos,
        hero_info: arenaTrainerInfo(tables, state, hero, group.hero_skills ?? [], trainerModules),
    }
}
function saveArenaGroup(arena, protocol, group, state) {
    // Formation.Populate reads the trainer and main control independently
    // of the duel blob. A trial trainer's config ID is not an owned GUID.
    const trainer = findActor(heroView(state), group.hero)
    const control = trainer?.guid ?? '0'
    const saved = arena.groups.find((g) => g.id === group.slot)
    const fields = {
        pet_duel_group_info: protocol.encode('cs.PetDuelGroupInfo', group).toString('base64'),
        control,
        heros: trainer ? [{ hero_id: control, pet_id: '0' }] : [],
    }
    if (saved) Object.assign(saved, fields)
    else arena.groups.push({ id: group.slot, ...fields })
}
export function registerKiboDuel(on, tables, protocol) {
    registerDuelPresetEditing(on, tables, kiboDuelSnapshot)
    registerNpcArenaSummons(on)
    registerNpcArenaResults(on, tables)
    const prepare = (c, r) => {
        const row = tables.find('kibo_duel', r.u32)
        ensure(row, 'Unknown Kibo duel')
        const trials = duelTrials(tables, row, r.lessonPets, c.worldGridActive)
        for (const [id, trial] of trials) {
            ensure(trial, 'Trial pet configuration unavailable', ErrorCode.TrialPetNotExist)
            if (petView(c.state).some((p) => p.config_id === trial.trialPet) || c.state.kiboDuelTrialProfiles?.[id])
                continue
            const profile = petData(
                tables,
                trial.trialPet,
                arenaPetGuid(c.state, { is_trial: true, id }),
                0,
                undefined,
                undefined,
                { temporary: true },
            )
            profile.lv = trial.trialPetLevel
            profile.grade = petGrade(tables, profile)
            ;(c.state.kiboDuelTrialProfiles ??= {})[id] = profile
        }
        const arena = ensureArenaFormationManager(c.state),
            groups = (c.state.kiboDuelGroups ??= {})
        const initial = lockedFormation(tables, c.state, row, trials)
        const group = preparedFormation(row, lockedDuelSlot, groups[lockedDuelSlot], initial)
        groups[lockedDuelSlot] = group
        const arenaGroup = preparedFormation(row, arenaLockedSlot, groups[arenaLockedSlot], group)
        groups[arenaLockedSlot] = arenaGroup
        const presetCount = Number(
            tables.get('game').find((row) => row.title === 'KIBO_DUEL_FORMATION_NUM_LIMIT')?.value,
        )
        ensure(
            Number.isInteger(presetCount) && presetCount > 0,
            'Kibo preset count is unavailable',
            ErrorCode.GameConfig,
        )
        if (
            !Number.isInteger(c.state.kiboDuelSlot) ||
            !(
                (c.state.kiboDuelSlot >= 1 && c.state.kiboDuelSlot <= presetCount) ||
                c.state.kiboDuelSlot === lockedDuelSlot
            )
        )
            c.state.kiboDuelSlot = 1
        saveArenaGroup(arena, protocol, arenaGroup, c.state)
        saveArenaGroup(arena, protocol, group, c.state)
        // Arena (type 6) lives in PlayerData; 10740 only populates KiBoDuelStore.
        c.pushBefore('CSProtoSyncPlayerData', { group_mgrs: [arena] })
        c.pushBefore('CSProtoKiboDuelGroupInfoSync', kiboDuelSnapshot(c.state, tables))
        return {}
    }
    on('KiboDuelGetGroup', prepare)
    on('KiboDuelGroupChange', (c, r) => {
        ensure(r.type === 6 && r.group, 'Invalid arena group type')
        const slot = Number(r.group.slot ?? 0)
        ensure(
            Number.isInteger(slot) && (slot === arenaLockedSlot || slot === lockedDuelSlot || (slot >= 1 && slot <= 5)),
            'Invalid arena group slot',
        )
        ensure(Array.isArray(r.group.pet_guids) && r.group.pet_guids.length === 8, 'Invalid arena pet slots')
        const row = tables.find('kibo_duel', r.group.duel_id)
        ensure(row, 'Unknown Kibo duel')
        // CheckPetValid accepts empty slots during editing. For a trial-only
        // lesson, validate the other slots before writing either saved copy.
        const trials =
            row.levelType === 2 && (slot === lockedDuelSlot || slot === arenaLockedSlot)
                ? duelTrials(tables, row, r.group.pet_guids)
                : null
        const seen = trials && new Set()
        const owned = trials ? null : actorReader(petView(c.state))
        const pet_guids = r.group.pet_guids.map((p) => {
            const id = String(p.id ?? '0'),
                is_trial = !!p.is_trial
            if (id !== '0' && trials) {
                ensure(is_trial, 'This duel only permits trial pets', ErrorCode.LKiboDuelOnlyTrialPet)
                const trialId = Number(id)
                ensure(trials.get(trialId), 'Trial pet is not configured for this duel', ErrorCode.TrialPetNotExist)
                ensure(!seen.has(trialId), 'Duplicate arena pet', ErrorCode.KiboDuelGroupSamePet)
                seen.add(trialId)
            } else if (id !== '0')
                ensure(is_trial ? !!tables.find('trial_pet', Number(id)) : !!owned(id), 'Invalid arena pet')
            return { is_trial, id }
        })
        const existing = c.state.kiboDuelGroups?.[slot],
            hero = String(r.group.hero ?? existing?.hero ?? '0')
        const trialTrainer = row.trialRole ? arenaTrainer(tables, c.state, row) : null
        ensure(
            hero === '0' ||
                c.state.player.heros_info.heros.some((h) => h.guid === hero) ||
                (trialTrainer && [String(trialTrainer.conf_id), trialTrainer.guid].includes(hero)),
            'Arena hero not owned',
        )
        const hero_skills = r.group.hero_skills ?? []
        ensure(
            hero_skills.length <= duelSkillLimit(row),
            'Too many active arena skills',
            ErrorCode.KiboDuelSkillExceedMaxNum,
        )
        const prepared =
            (slot === arenaLockedSlot || slot === lockedDuelSlot) && row.kiboLock && existing?.duel_id === row.id
        if (prepared) {
            for (let i = 0; i < existing.index; i++) {
                const fixed = existing.pet_guids[i]
                ensure(
                    fixed && pet_guids[i]?.id === fixed.id && pet_guids[i].is_trial === fixed.is_trial,
                    'Cannot replace a locked arena member',
                    ErrorCode.InvalidArgument,
                )
            }
        }
        const group = {
            slot,
            pet_guids: normalizeArenaPets(pet_guids),
            hero: trialTrainer ? String(trialTrainer.conf_id) : hero,
            hero_skills,
            duel_id: row.id,
            index: prepared ? existing.index : Number(r.group.index ?? existing?.index ?? 0),
        }
        const arena = ensureArenaFormationManager(c.state)
        saveArenaGroup(arena, protocol, group, c.state)
        ;(c.state.kiboDuelGroups ??= {})[slot] = group
        c.pushBefore('CSProtoSyncPlayerData', { group_mgrs: [arena] })
        return {}
    })
    on('SetKiboDuelCurGroup', (c, r) => {
        ensure(r.type === 6, 'Invalid arena group type')
        const slot = Number(r.cur_group ?? 0),
            arena = ensureArenaFormationManager(c.state)
        ensure(
            Number.isInteger(slot) && ((slot >= 1 && slot <= 5) || arena.groups.some((g) => g.id === slot)),
            'Unknown arena group',
        )
        arena.last_group = arena.cur_group
        arena.cur_group = slot
        // Current11702 supersedes the older preset-only request. Preserve the
        // positive user selection used by10740; slot0 is a prepared NPC arena
        // projection rather than the persistent editor preset.
        if (slot > 0) c.state.kiboDuelSlot = slot
        c.pushBefore('CSProtoSyncPlayerData', { group_mgrs: [arena] })
        return {}
    })
    const createNpcArena = (c, r, restarting = false) => {
        const dungeon = tables.find('dungeon', r.dungeon_id),
            duel = dungeon && tables.find('kibo_duel', dungeon.gameplayID)
        ensure(
            dungeon?.dungeonType === 400 && duel?.dungeonId === dungeon.id,
            'Unsupported dungeon',
            ErrorCode.InvalidProtoID,
        )
        const map = tables.find('kibo_duel_map', duel.mapId),
            scene = Number(map?.art)
        ensure(
            Number.isInteger(scene) && scene > 0,
            'Invalid arena scene configuration',
            ErrorCode.KiboDuelConfArtMapNone,
        )
        npcDuelEntry(tables, duel.id)
        if (!restarting && !c.state.multiCampaign) requireNpcDuelUnlocked(tables, c.state, duel)
        // Current teaching opens petDuelOutside/pagePetDuelMain, builds slot98
        // locally, then sends 11701/11702 and 9510 without the 10751 query. Only a
        // fresh configured trial lesson needs the same authoritative profiles
        // and inside-arena slot0 projection as that optional query prepares.
        const lessons = tables.get('train_task').filter((row) => row.groupType === 3 && row.dungeonId === duel.id)
        ensure(lessons.length <= 1, 'Duel teaching entry is ambiguous', ErrorCode.GameConfig)
        if (lessons.length && !c.state.multiCampaign) {
            ensure(duel.levelType === 2, 'Duel teaching formation model is not implemented', ErrorCode.FunctionClosed)
            const rule = String(lessons[0].unlockCondition).split('#').map(Number)
            ensure(
                rule.length === 2 && rule.every(Number.isSafeInteger) && rule[1] > 0,
                'Duel teaching unlock configuration is malformed',
                ErrorCode.GameConfig,
            )
            ensure(rule[0] === 2004, 'Duel teaching unlock model is not implemented', ErrorCode.FunctionClosed)
            ensure(c.state.player.basic_info.lv >= rule[1], 'Duel teaching is locked', ErrorCode.TeachUnlock)
            const submitted = c.state.kiboDuelGroups?.[lockedDuelSlot]
            prepare(c, { u32: duel.id, lessonPets: submitted?.duel_id === duel.id ? submitted.pet_guids : undefined })
        }
        // SceneData.Init(KiboArenaMapMono) takes the blue trainer position.
        // The generic dungeon.position is reused across different arenas.
        const trainerSpawn = arenaPoint(tables, map, 'nestBorthPos1', 100)
        const arena = ensureArenaFormationManager(c.state),
            formation =
                duel.kiboLock || duel.levelType === 2
                    ? c.state.kiboDuelGroups?.[arenaLockedSlot]
                    : selectedArenaGroup(c.state)
        ensure(formation, 'Arena formation unavailable')
        if ([arenaLockedSlot, lockedDuelSlot].includes(formation.slot))
            ensure(formation.duel_id === duel.id, 'Locked formation belongs to another duel')
        validateNpcDuelFormation(tables, c.state, duel, formation)
        const petGuids = formation.pet_guids.filter((p) => p.id !== '0').map((p) => p.guid)
        ensure(petGuids.length >= Number(duel.minimumKibo), 'Not enough arena pets')
        const active = c.state.multiCampaign
        ensure(
            !active || (active.dungeon_id === dungeon.id && active.status >= 2 && active.status <= 3),
            'Another dungeon is active',
        )
        let party
        if (!active) {
            if (!restarting) {
                party = snapshotDungeonParty(c)
                if (c.state.world.map_id !== scene) publishDungeonMapQuit({ ...c, push: c.pushBefore })
                rememberMap(c, scene)
            }
            delete c.state.combat
            const w = c.state.world
            w.map_id = scene
            w.point_id = 0
            w.area_id = 0
            w.pos = { ...trainerSpawn.pos }
            w.angle = trainerSpawn.angle
            c.state.multiCampaign = {
                dungeon_id: dungeon.id,
                duel_id: duel.id,
                status: 2,
                start_time: String(c.now),
                dungeon_scene_id: scene,
                map_id: scene,
                line_id: 1,
                arena_status: 2,
                formation_slot: formation.slot,
            }
        }
        const { duel_id, arena_status, formation_slot, ...info } = c.state.multiCampaign
        const hero = prepareArenaTrainer(tables, c.state, duel, formation)
        if (!petGuids.includes(c.state.kiboDuelFirstGuid)) c.state.kiboDuelFirstGuid = petGuids[0]
        const trainerModules = heroModules(tables, c.state, hero)
        const selfAttributes = arenaAttributePayload(tables, c.state, trainerModules)
        initializeNpcDuelBattle(tables, c.state, selfAttributes, c.now)
        c.state.combat.npcDuel = {
            ...c.state.combat.npcDuel,
            trainer_guid: hero.guid,
            ...(!active && { load_started_ms: arenaMillis(c) }),
            ...(party ? { return_party: party } : {}),
        }
        if (duel.trialRole) {
            c.pushBefore('CSProtoTrialDatas', trialPayload(c.state))
            syncBattle({ ...c, push: c.pushBefore })
        }
        const name = Buffer.from(c.state.player.basic_info.name, 'base64').toString('utf8')
        c.pushBefore('CSProtoKiboDuelFightingInfoSync', { id: duel.id, status: 2, start_time: c.now })
        c.pushBefore('CSProtoMultiCampaignInfoSync', { camp: [info] })
        c.pushBefore('CSProtoCurMultiCampaignInfoSync', info)
        c.pushBefore('CSProtoMultiCampaignBaseInfoSync', {
            dungeon_id: dungeon.id,
            dungeon_scene_id: scene,
            player_list: [currentMapMember(c.state, c.id, { hero })],
            team_option_list: [{ player_id: c.id, stay: true }],
            player_status_list: [{ player_id: c.id, status: 1 }],
        })
        c.pushBefore('CSProtoKiboDuelArenaPlayerBaseInfo', {
            infos: [{ player_id: c.id, name, player_camp: 1, hero_guid: hero.guid, hero_conf_id: hero.conf_id }],
        })
        // 9510 and 11850 both install a new SceneProxy before 11801. Keep
        // the rematch ACK last and leave entity creation to 9596.
        worldSync({ ...c, push: c.pushBefore }, {}, WORLD_MAP_CMD_ENTER, false, { freshAttempt: !active })
        c.pushBefore('SCProtoServerDamageModeSync', { is_server_damage: false })
        publishNpcArenaClock(c)
        c.resetSoloArenaLobby?.()
        const run = c.state.combat.npcDuel
        if (!active) {
            c.pushBefore('CSProtoObjBattleInfoSync', {
                infos: [{ uuid: npcTrainerGuid(run), hp: 1, sp: 1, alive_state: 0, reason: 0 }],
            })
            c.pushBefore('CSProtoObjBattleInfoSync', {
                infos: [
                    {
                        uuid: run.trainer_guid,
                        ...arenaTrainerVitals(tables, selfAttributes.hero_info, trainerModules),
                        reason: 0,
                    },
                ],
            })
        }
        c.pushBefore('SCProtoKiboDuelSingleInfoSync', {
            player_id: c.id,
            player_camp: 1,
            dungeon_id: dungeon.id,
            attr: arenaRosterAttributes(selfAttributes),
            name,
        })
        if (restarting) return {}
        c.pushBefore('CSProtoKiboDuelAttrInfoSync', selfAttributes)
        // The local hand and first pick depend on both 11700 rosters. Do
        // not publish them to a proxy still waiting for its 9602 callback.
        if (c.state.multiCampaign.arena_status === 2) return {}
        c.pushBefore('SCProtoKiboDuelArenaCardInfoSync', { pet_guids: petGuids })
        c.pushBefore(
            'SCProtoKiboDuelArenaFirstInfoSync',
            arenaFirstCardInfo(tables, c.state, c.id, c.state.kiboDuelFirstGuid, true),
        )
        const phase = c.state.multiCampaign.arena_status
        const arenaInfo = {
            status_endtime: [3, 4].includes(phase)
                ? npcArenaDeadlineSeconds(c, phase === 3 ? run.first_until : run.end_at)
                : String(c.now + Number(duel.time || 300)),
            enter_type: 0,
        }
        c.push('SCProtoKiboDuelArenaInfoSync', { ...arenaInfo, status: c.state.multiCampaign.arena_status })
        return {}
    }
    on('MultiCampaignCreate', (c, r) => (r.scene_type === 12 ? startMaterialDungeon(c, r) : createNpcArena(c, r)))
    // Retained historical receiver. The current catalogue marks this name
    // retired; its presence does not prove a current teaching-page sender.
    // A current replacement must be traced before enabling that entry route.
    on('KiboDuelStart', (c, r) => {
        const { duel } = npcDuelEntry(tables, r.u32)
        ensure(
            tables.get('train_task').some((row) => row.groupType === 3 && row.dungeonId === duel.id),
            'Not a configured duel teaching entry',
            ErrorCode.TrainTaskConfNone,
        )
        prepare(c, { u32: duel.id })
        return createNpcArena(c, { dungeon_id: duel.dungeonId })
    })
    const restart = (c) => {
        const run = c.state.combat?.npcDuel,
            campaign = c.state.multiCampaign
        ensure(run && campaign, 'No active NPC arena', ErrorCode.NotInMultiCampaign)
        ensure(
            run.map_id === c.state.world.map_id && campaign.map_id === c.state.world.map_id,
            'NPC arena restart scene is not active',
            ErrorCode.NotInDungeonMap,
        )
        if (campaign.arena_status === 2 && run.restart_of !== undefined) return
        ensure(run.result && tables.find('kibo_duel', run.duel_id)?.isRechallenge, 'NPC arena cannot restart yet')
        publishDungeonMapQuit({ ...c, push: c.pushBefore })
        cancelArenaSummonPresentation(c)
        retireNpcArenaActors(c.state)
        withdrawNpcArena(run, c.pushBefore)
        restoreTrainerBar(c.state, run, c.pushBefore)
        const dungeon = campaign.dungeon_id
        delete c.state.multiCampaign
        delete c.state.combat
        delete c.state.kiboDuelLoadingCompleteAt
        delete c.state.kiboDuelFirstConfirmedAt
        createNpcArena({ ...c, push: c.pushBefore }, { dungeon_id: dungeon }, true)
        c.state.combat.npcDuel = {
            ...c.state.combat.npcDuel,
            entities_sent: false,
            restart_of: run.generation,
            ...(run.return_party ? { return_party: run.return_party } : {}),
        }
    }
    on('MultiCampaignRestart', (c) => {
        if (['material', 'weekly', 'crisis'].includes(c.state.entrust?.run?.kind)) return restartMaterialDungeon(c)
        restart(c)
        return {}
    })
    on('ArenaRestartConfirm', (c, r) => {
        ensure([0, 1, 2].includes(r.op ?? 0), 'Invalid arena restart operation')
        if (r.op !== 2) restart(c)
        return { op: r.op === 2 ? 2 : 1, ret_code: ErrorCode.Succ }
    })
    on('StartDungeonClientOk', (c) => {
        if (c.state.cultTrial?.map_id === c.state.world.map_id) {
            startCultTrialBattle(c)
            return {}
        }
        if (c.state.abyssRun !== undefined) {
            const response = acknowledgeAbyssSceneLoaded(tables, c.state)
            publishAbyssClock(c)
            publishAbyssEnemyPresence(c)
            // A reconnect can load the graph without EnterDungeonScene.
            // Prime the current wave before replaying its pending story.
            publishAbyssIntro(c)
            return response
        }
        if (c.state.storyCampaign) {
            ensure(c.state.storyCampaign.map_id === c.state.world.map_id, 'Story dungeon scene is not active')
            c.state.storyCampaign.loading_complete_at ??= c.now
            delete c.state.storyCampaign.restart_pending_load
            c.pushBefore('CSProtoCampaignInfoSync', storyCampaignSnapshot(c.state, c.arena_now_ms))
            syncStoryCampaignEnemies(c)
            return {}
        }
        const entrust = c.state.entrust?.run
        if (entrust && [2, 3, 4].includes(entrust.status)) {
            ensure(c.state.world.map_id === entrust.map_id, 'Entrust scene is not active')
            ensureEntrustSceneObjects(tables, c.state, c.now, { activationMs: campaignReceiptMillis(c) })
            entrust.loading_complete_at ??= c.now
            delete entrust.restart_pending_load
            syncEntrust(c, entrust)
            return {}
        }
        const info = c.state.multiCampaign
        ensure(info?.status >= 2 && c.state.world.map_id === info.map_id, 'No active dungeon')
        syncLoadedNpcArena(c)
        return {}
    })
    on('MultiCampaignPlayerLoadingPageComplete', (c) => {
        if ([2, 3, 4].includes(c.state.entrust?.run?.status) && c.state.entrust.run.map_id === c.state.world.map_id)
            return {}
        const info = c.state.multiCampaign
        ensure(
            [2, 3, 4, 5, 6, 7].includes(info?.arena_status) && c.state.world.map_id === info.map_id,
            'No active arena loading',
        )
        //9604 closes the loading page after9602 entity readiness. It must
        // neither advance the battle phase nor restart the selection timer.
        ensure(c.state.kiboDuelLoadingCompleteAt, 'Arena entities are not ready')
        return {}
    })
    on('KiboDuelArenaSetFirstReq', (c, r) => {
        const info = c.state.multiCampaign,
            group = selectedArenaGroup(c.state),
            guid = String(r.pet_guid ?? '0')
        ensure(
            info?.arena_status === 3 && group?.pet_guids.some((p) => p.guid === guid && p.id !== '0'),
            'First pet is not in arena formation',
        )
        c.state.kiboDuelFirstGuid = guid
        c.pushBefore('SCProtoKiboDuelArenaFirstInfoSync', arenaFirstCardInfo(tables, c.state, c.id, guid, true))
        return {}
    })
    on('KiboDuelArenaFirstConfirmReq', (c) => {
        const info = c.state.multiCampaign,
            group = selectedArenaGroup(c.state),
            guid = c.state.kiboDuelFirstGuid
        if ([4, 6].includes(info?.arena_status) && c.state.kiboDuelFirstConfirmedAt) return {}
        ensure(
            info?.arena_status === 3 && group?.pet_guids.some((p) => p.guid === guid && p.id !== '0'),
            'No first arena pet selected',
        )
        startNpcArenaRound(c)
        return {}
    })
    const quit = (c) => {
        if (c.state.sharedTeamRun) return c.sharedTeamRuns.exitScene(c, exitEntrust)
        if (!c.state.entrust?.run && !c.state.multiCampaign && c.sharedTeamRuns?.repeatSceneExit(c)) return {}
        if (c.state.entrust?.run) return exitEntrust(c, { multiQuit: true })
        const info = c.state.multiCampaign
        ensure(info && info.status >= 2, 'No active dungeon')
        const run = c.state.combat?.npcDuel
        const soloNpc = !!run && run.map_id === info.map_id
        if (soloNpc) cancelArenaSummonPresentation(c)
        clearArenaStageBuffs(c)
        info.status = 1
        info.end_time = String(c.now)
        const { duel_id, arena_status, formation_slot, ...wire } = info
        c.pushBefore('CSProtoMultiCampaignInfoSync', { camp: [wire] })
        c.pushBefore('CSProtoCurMultiCampaignInfoSync', wire)
        if (run?.result) c.pushBefore('SCProtoKiboDuelArenaInfoSync', { status: 7, ...run.result_stage })
        const previous = c.state.worldHistory?.pop()
        ensure(previous, 'Dungeon return position unavailable')
        // 9511 returns first. Then retire the old proxy before priming the
        // permanent actors, keeping the arena's copy state out of the world.
        if (soloNpc) {
            publishDungeonMapQuit(c)
            withdrawNpcArena(run, c.push)
            restoreTrainerBar(c.state, run, c.push)
        }
        Object.assign(c.state.world, previous)
        retireNpcArenaActors(c.state)
        delete c.state.combat
        if (clearArenaTrialTrainer(c.state)) {
            c.pushBefore('CSProtoTrialDatas', trialPayload(c.state))
            c.pushBefore('CSProtoSyncPlayerData', { heros_info: c.state.player.heros_info })
        }
        if (soloNpc) {
            const publish = worldSync(c, {}, WORLD_MAP_CMD_ENTER, true, { deferPublish: true })
            restoreDungeonParty(c, run.return_party)
            syncDungeonReturnBattle(c, publish)
            c.push('SCProtoServerDamageModeSync', { is_server_damage: false })
        } else worldSync(c)
        delete c.state.multiCampaign
        delete c.state.kiboDuelLoadingCompleteAt
        delete c.state.kiboDuelFirstGuid
        delete c.state.kiboDuelFirstConfirmedAt
        if (soloNpc) {
            c.clearSoloCampaignMembers?.()
            c.resetSoloArenaLobby?.()
        }
        return {}
    }
    on('MultiCampaignQuit', quit)
    on('KiboDuelQuit', (c) => {
        ensure(c.state.combat?.npcDuel?.map_id === c.state.world.map_id, 'No active NPC arena')
        return quit(c)
    })
}
