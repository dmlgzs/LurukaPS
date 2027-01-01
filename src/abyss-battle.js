import { markAchievementSource } from './dirty-rows.js'
import { abyssTables } from './abyss-catalog.js'
import { hasWorldDraft, worldView } from './world-object-draft.js'
import { activeAbyssRotation } from './abyss-rotation.js'
import { abyssBattlePlan } from './abyss-battle-config.js'
import { ensureAbyssScene } from './abyss-scene.js'
import { publishPartialDungeonDeaths } from './dungeon-enemy-visibility.js'
import { abyssModeRecord, abyssDungeonInfo } from './abyss-run.js'
import { abyssDataSnapshot, abyssLevelInfo, abyssWireData } from './abyss-data.js'
import { rememberRotationWin } from './abyss-rotation-carry.js'
import { recordBattlePassAbyssStars } from './battle-pass-tasks.js'
import { completedEnemyGroup } from './enemy-group-completion.js'
import { abyssPetHealth } from './battle.js'
export { abyssPetVitals } from './battle.js'
import { friendlyPetSp } from './friendly-pet-state.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { beginAbyssIntro, publishAbyssIntro } from './abyss-intro.js'
import { abyssRoomElapsed, abyssRoomMillis, publishAbyssClock, startAbyssRoomClock } from './abyss-clock.js'
import { campaignReceiptMillis } from './solo-campaign-time.js'
import { publishAbyssEnemyPresence } from './abyss-presence.js'
import { recordPetDefeat } from './pet-defeat-progress.js'
import { notifyConditionAchievements } from './achievements.js'
export function requireAbyssRun(c) {
    const run = c.state.abyssRun
    ensure(run && run.map_id === c.state.world.map_id, 'No current abyss challenge', ErrorCode.AbyssNoChallengeList)
    if (run.mode === 3) {
        const rotation = activeAbyssRotation(abyssTables(c.tables), c.now)
        ensure(rotation?.id === run.rotation_id, 'Abyss rotation changed', ErrorCode.AbyssRotationChange)
        run.rotation_end = rotation.effectiveEnd
    }
    return run
}
function heroStates(state) {
    return new Map(state.player.heros_info.battle_infos.map((x) => [x.hero_id, x]))
}
export function abyssRunTime(run, now, at = now * 1000) {
    // GetAllLevelCostTime adds the previous rooms' seconds to runningTimeMS / 1000.
    return run.total_battle_time + (['running', 'intro'].includes(run.phase) ? abyssRoomElapsed(run, now, at) : 0)
}
function rotationBoundary(run, now) {
    return run.mode === 3 && run.rotation_end > 0 && now >= run.rotation_end
}
export function abyssTimeoutDue(external, state, now, at = now * 1000) {
    return abyssClockDue(external, state, now, at, false)
}
export function abyssClockDue(external, state, now, at, includeTargets = true) {
    const run = state.abyssRun
    if (!run || run.map_id !== state.world.map_id || run.phase !== 'running') return false
    ensure(
        [now, run.real_start_time, run.total_battle_time].every((value) => Number.isSafeInteger(value) && value >= 0),
        'Abyss timer state is malformed',
        ErrorCode.GameConfig,
    )
    const elapsed = abyssRunTime(run, now, at)
    const targetsOnly = !rotationBoundary(run, now) && elapsed < abyssBattlePlan(external, run.dungeon_id).limit
    if (targetsOnly && (!includeTargets || !hasFailedTarget(external, run, elapsed))) return false
    return {
        targetsOnly,
        instance_id: run.instance_id,
        map_id: run.map_id,
        part_index: run.part_index,
        dungeon_id: run.dungeon_id,
        real_start_time: run.real_start_time,
        real_start_ms: run.real_start_ms,
    }
}
export function expireAbyssTimeout(c, expected) {
    const due = abyssClockDue(c.tables, c.state, c.now, campaignReceiptMillis(c))
    if (!due || !expected || Object.keys(due).some((key) => due[key] !== expected[key])) return false
    if (due.targetsOnly) {
        publishLiveTargets(c)
        return true
    }
    // Reuse the actual defeat/ledger/scene producer. A timer never marks a wave
    // dead, starts another room, grants stars or creates reward receipts.
    return advanceAbyssCombat(c)
}
// Compile once per level row. Idle checks compare integers without creating
// task objects, and only a newly failed objective requires a transaction.
const targetRules = new WeakMap()
function rulesFor(tables, run) {
    const level = abyssTables(tables).find('abbys_level', run.level_id)
    ensure(level, 'Abyss level configuration unavailable', ErrorCode.AbyssInvalidLevel)
    let rules = targetRules.get(level)
    if (!rules) {
        rules = String(level.challenge)
            .split('|')
            .map((text) => {
                const [kind, a, b, ...extra] = text.split('#').map(Number)
                ensure(
                    !extra.length &&
                        ((kind === 3006 && Number.isSafeInteger(a) && a > 0 && b === undefined) ||
                            (kind === 60007 && a === 0 && b === 1)),
                    'Unsupported abyss star condition',
                    ErrorCode.GameConfig,
                )
                return { timed: kind === 3006, limit: kind === 3006 ? a : b }
            })
        targetRules.set(level, rules)
    }
    return rules
}
function hasFailedTarget(tables, run, elapsed) {
    const rules = rulesFor(tables, run)
    for (let i = 0; i < rules.length; i++) {
        const rule = rules[i]
        if (run.task_tags?.[i]?.status !== 3 && (rule.timed ? elapsed : run.dead_hero_ids.length) >= rule.limit)
            return true
    }
    return false
}
export function abyssTaskTags(tables, run, now, final = false, at = now * 1000) {
    const elapsed = abyssRunTime(run, now, at)
    return rulesFor(tables, run).map(({ timed, limit }, index) => {
        // 60007#0#1 counts distinct fallen formation heroes, never their pets.
        const progress = timed ? elapsed : run.dead_hero_ids.length
        return { tag_type: index, tag_progress: String(progress), status: progress >= limit ? 3 : final ? 2 : 1 }
    })
}
function publishLiveTargets(c) {
    const run = c.state.abyssRun
    run.task_tags = abyssTaskTags(c.tables, run, c.now, false, campaignReceiptMillis(c))
    c.push('SCProtoAbyssDungeonInfoSync', abyssDungeonInfo(c.state))
}
function saveAbyssProgress(c) {
    const s = c.state,
        run = s.abyssRun
    // Only completion needs a writable progress ledger. Ordinary combat only
    // updates the small runtime fork and the existing battle-info arrays.
    s.abyss = { ...s.abyss, modes: { ...s.abyss?.modes } }
    markAchievementSource(s, 'abyss-level-stars')
    if (run.mode === 3) s.abyss.rotation = { ...s.abyss.rotation, levels: { ...s.abyss.rotation.levels } }
    else s.abyss.modes[run.mode] = { ...s.abyss.modes[run.mode], levels: { ...s.abyss.modes[run.mode].levels } }
    const saved = abyssModeRecord(s, run.mode, { id: run.rotation_id }),
        old = saved.levels[run.level_id],
        passed = run.phase === 'won' && run.part_index === run.rooms.length - 1 && run.challenges.every((x) => x.win),
        stars = passed ? run.task_tags.filter((x) => x.status === 2).length : 0
    saved.levels[run.level_id] = {
        ...old,
        challenge_list: structuredClone(run.challenges),
        passed: old.passed || passed,
        star_num: Math.max(old.star_num ?? 0, stars),
        task_tags_list: passed && stars >= (old.star_num ?? 0) ? run.task_tags : old.task_tags_list,
    }
    if (passed && run.mode === 3) {
        rememberRotationWin(c.tables, s.abyss, activeAbyssRotation(c.tables, c.now))
        recordBattlePassAbyssStars(c.tables, s, run.mode, old.star_num ?? 0, stars, c.now)
    }
    c.push('SCProtoAbyssLevelInfoUpdate', {
        mode: run.mode,
        level_info: abyssLevelInfo(abyssTables(c.tables), run.mode, run.level_id, saved.levels[run.level_id]),
    })
    const improved = (passed && old.passed !== true) || stars > (old.star_num ?? 0)
    if (passed && improved) c.abyssLevelImproved = run.level_id
    if (passed && improved && run.mode !== 3) {
        c.activityCatalog?.notifyAbyssStars(
            { ...c, pushBefore: c.push },
            run.level_id,
            old.passed ? (old.star_num ?? 0) : 0,
            saved.levels[run.level_id].star_num,
        )
    }
    return improved
}
export function syncAbyssBattleScene(c) {
    const run = c.state.abyssRun
    const activating =
        ['running', 'intro'].includes(run.phase) &&
        (run.wave_objects ?? []).some((id) => worldView(c.state)?.[run.map_id + ':' + id]?.active !== true)
    ensureAbyssScene(c.tables, c.state, c.now, campaignReceiptMillis(c))
    if (['running', 'intro'].includes(run.phase))
        run.task_tags = abyssTaskTags(c.tables, run, c.now, false, campaignReceiptMillis(c))
    publishAbyssClock(c)
    c.push('SCProtoAbyssDungeonInfoSync', { ...abyssDungeonInfo(c.state), task_tags_list: run.task_tags ?? [] })
    publishAbyssEnemyPresence(c, () =>
        c.push('CSProtoWorldMapSync', {
            // Current ServerMap.ParseObjectServerData clears entity/world
            // caches on42, including inactive-to-active groups. A47 refresh
            // alone retains them. Rebuild only on actual wave admission;
            // duplicate live snapshots retain47 and preserve damaged HP.
            cmd: activating ? 42 : 47,
            creator_id: c.id,
            map_id: run.map_id,
            map_info: { creator_id: c.id, map_id: run.map_id, objs: run.scene_objects },
        }),
    )
}
export function startAbyssBattle(c) {
    const run = requireAbyssRun(c),
        plan = abyssBattlePlan(c.tables, run.dungeon_id)
    if (run.phase === 'intro') {
        syncAbyssBattleScene(c)
        publishAbyssIntro(c)
        return {}
    }
    if (run.phase === 'running') {
        if (advanceAbyssCombat(c)) return {}
        syncAbyssBattleScene(c)
        return {}
    }
    ensure(run.phase === 'ready', 'Abyss room is already settled', ErrorCode.AbyssInvalidChallengeLevel)
    run.phase = 'running'
    startAbyssRoomClock(c)
    run.wave_index = 0
    run.wave_objects = plan.waves[0].objects.slice()
    run.completed_objects = []
    beginAbyssIntro(c)
    syncAbyssBattleScene(c)
    publishAbyssIntro(c)
    return {}
}
export function updateAbyssPetHealth(c, id, delta, hurt) {
    const previous = abyssPetHealth(c, id)
    if (!previous) return null
    const { run, max } = previous,
        hp = previous.hp === 0 ? 0 : Math.max(0, Math.min(max, previous.hp + delta))
    run.pet_hp = { ...run.pet_hp, [id]: hp }
    recordPetDefeat(c, { actorId: id, previousHp: previous.hp, hp, delta, hurt, lifecycle: 'abyss-formation' })
    return { uuid: id, hp, sp: friendlyPetSp(c.state, id), alive_state: hp > 0 ? 0 : 1, reason: 0 }
}
function settleAbyssRoom(c, win, expiredRotation = false) {
    forkAbyssScene(c)
    const run = c.state.abyssRun,
        states = heroStates(c.state),
        part = run.challenges[run.part_index],
        elapsedMs = Math.min(
            abyssRoomMillis(run, campaignReceiptMillis(c)),
            Math.max(0, abyssBattlePlan(c.tables, run.dungeon_id).limit - run.total_battle_time) * 1000,
        ),
        cost = Math.floor(elapsedMs / 1000)
    run.clock_final_ms = elapsedMs
    run.total_battle_time += cost
    run.phase = win ? 'won' : 'lost'
    run.end_time = c.now
    run.challenges = run.challenges.map((x, i) =>
        i !== run.part_index
            ? x
            : {
                  ...part,
                  win,
                  battle_time: cost,
                  dead_hero_num: part.heros.filter((x) => run.dead_hero_ids.includes(x.hero.hero_guid)).length,
                  heros: part.heros.map((x) => ({
                      ...x,
                      hp: states.get(x.hero.hero_guid)?.hp ?? 0,
                      pet_hp: x.hero.pet_guid === '0' ? 0 : (run.pet_hp?.[x.hero.pet_guid] ?? x.pet_hp),
                  })),
              },
    )
    const final = win && run.part_index === run.rooms.length - 1
    run.task_tags = abyssTaskTags(c.tables, run, c.now, final)
    if (!win) run.task_tags = run.task_tags.map((x) => ({ ...x, status: 3 }))
    // 11456 dereferences level_info on the client. An expired room no
    // longer belongs to the snapshot and must never replace the new ledger.
    const improved = !expiredRotation && saveAbyssProgress(c)
    syncAbyssBattleScene(c)
    c.push('CSProtoAbyssDungeonEndSync', {
        type: run.mode,
        state: win ? 3 : 4,
        star: final ? run.task_tags.filter((x) => x.status === 2).length : 0,
        cost_time: cost,
        total_cost_time: run.total_battle_time,
        heros: run.challenges[run.part_index].heros,
        last_dungeon: run.part_index === run.rooms.length - 1,
        task_tags_list: run.task_tags,
    })
    if (expiredRotation)
        c.push('SCProtoAbyssData', abyssWireData(abyssDataSnapshot(abyssTables(c.tables), c.state, c.now)))
    if (improved) notifyConditionAchievements({ ...c, pushBefore: c.push }, 'abyss-level-stars')
}
function forkAbyssScene(c) {
    if (hasWorldDraft(c.state)) return
    const run = c.state.abyssRun
    c.state.worldObjects = { ...c.state.worldObjects }
    for (const row of run.scene_objects ?? []) {
        const key = run.map_id + ':' + row.obj_id
        c.state.worldObjects[key] = { ...c.state.worldObjects[key] }
    }
}
// Validate before 10705 writes HP, kill credit or damage receipts. The same
// plan is used after reduction, with no second lookup on ordinary hits.
export function admitAbyssReport(c) {
    const run = c.state.abyssRun
    if (!run || run.map_id !== c.state.world.map_id || run.phase !== 'running') return null
    if (rotationBoundary(run, c.now)) {
        const tables = abyssTables(c.tables)
        const current = activeAbyssRotation(tables, c.now)
        if (current?.id !== run.rotation_id) {
            settleAbyssRoom(c, false, true)
            return null
        }
        // The offline schedule can extend the same season. Its new deadline
        // does not reset the running room's battle clock.
        run.rotation_end = current.effectiveEnd
        c.push('SCProtoAbyssData', abyssWireData(abyssDataSnapshot(tables, c.state, c.now)))
    }
    const plan = abyssBattlePlan(c.tables, run.dungeon_id)
    if (abyssRunTime(run, c.now, campaignReceiptMillis(c)) >= plan.limit) {
        settleAbyssRoom(c, false)
        return null
    }
    return plan
}
export function advanceAbyssCombat(c, deaths, admittedPlan) {
    const run = c.state.abyssRun
    if (!run || run.map_id !== c.state.world.map_id || run.phase !== 'running') return false
    const plan = admittedPlan ?? admitAbyssReport(c)
    if (!plan) return true
    const states = heroStates(c.state),
        ids = run.challenges[run.part_index].heros.map((x) => x.hero.hero_guid).filter((x) => x !== '0')
    const previousFallen = run.dead_hero_ids.length
    for (const id of ids) if (states.get(id)?.hp === 0 && !run.dead_hero_ids.includes(id)) run.dead_hero_ids.push(id)
    if (ids.every((id) => states.get(id)?.hp === 0)) {
        settleAbyssRoom(c, false)
        return true
    }
    // The compiled current-wave slots are tiny. Do not resolve all table/task
    // enemy definitions again on every hit; verify the full group only at death.
    if (!run.wave_objects.every((id) => plan.slots.get(id).every((x) => c.state.combat?.entities[x.uuid]?.hp === 0))) {
        const scene = publishPartialDungeonDeaths(c, run, run.wave_objects, deaths)
        if (scene) run.scene_objects = scene
        if (
            run.dead_hero_ids.length !== previousFallen &&
            hasFailedTarget(c.tables, run, abyssRunTime(run, c.now, campaignReceiptMillis(c)))
        )
            publishLiveTargets(c)
        return false
    }
    if (
        !run.wave_objects.every((id) =>
            completedEnemyGroup(abyssTables(c.tables), c.state, ((3n << 56n) | BigInt(id)).toString()),
        )
    )
        return false
    forkAbyssScene(c)
    run.completed_objects = [...(run.completed_objects ?? []), ...run.wave_objects]
    const next = plan.waves[run.wave_index + 1]
    if (next) {
        run.wave_index++
        run.wave_objects = next.objects.slice()
        beginAbyssIntro(c)
        syncAbyssBattleScene(c)
        publishAbyssIntro(c)
    } else settleAbyssRoom(c, true)
    return true
}
