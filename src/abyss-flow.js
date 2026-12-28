import { pushSceneMode } from './scene-mode.js'
import { worldView, removeWorld } from './world-object-draft.js'
import { observeAcceptedHeroVitals, invalidateTrackedHeroes, invalidateMedicineContext } from './medicine-state.js'
import { requireAbyssRun, abyssTaskTags } from './abyss-battle.js'
import { abyssTables, abyssRoute } from './abyss-catalog.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { heroBattleLimits, syncBattle } from './battle.js'
import { readFormationManager, retireTrialActors } from './trial-actors.js'
import { abyssModeRecord } from './abyss-run.js'
import { publishAbyssHeroMapElements } from './abyss-buffs.js'
import { clearAbyssEnemyPresence } from './abyss-presence.js'
import { recordLastAbyssChallengeMode } from './abyss-last-mode.js'
import { restoreDungeonParty } from './dungeon-party-return.js'
export function nextAbyssRoom(c) {
    const run = requireAbyssRun(c)
    if (run.phase === 'ready' && run.last_transition === 'next') return run
    ensure(
        run.phase === 'won' && run.challenges[run.part_index]?.win,
        'Current abyss room is not won',
        ErrorCode.AbyssInvalidChallengeLevel,
    )
    const next = run.rooms[run.part_index + 1]
    ensure(next, 'Abyss challenge has no next room', ErrorCode.AbyssInvalidChallengeLevel)
    const { route, point } = abyssRoute(abyssTables(c.tables), next.dungeon_id)
    ensure(route.map_id === next.map_id, 'Saved abyss room mapping changed', ErrorCode.InstanceSceneConfNotExist)
    clearAbyssEnemyPresence({ ...c, push: c.pushBefore ?? c.push })
    run.part_index++
    run.map_id = next.map_id
    run.dungeon_id = next.dungeon_id
    run.phase = 'ready'
    run.retry = false
    run.last_transition = 'next'
    for (const key of [
        'wave_index',
        'wave_objects',
        'completed_objects',
        'scene_objects',
        'real_start_time',
        'end_time',
        'initialized_map',
        'intro',
        'clock_paused_at',
        'clock_paused_seconds',
        'clock_last_report',
    ])
        delete run[key]
    run.task_tags = abyssTaskTags(c.tables, run, c.now)
    Object.assign(c.state.world, abyssTables(c.tables).position(point))
    return run
}
export function saveAbyssCheckpoint(state) {
    const run = state.abyssRun
    if (!run) return null
    if (run.mode === 3 && state.abyss?.rotation?.id !== run.rotation_id) return null
    let won = 0
    while (run.challenges[won]?.win) won++
    const mode = abyssModeRecord(state, run.mode, { id: run.rotation_id }),
        record = mode.levels[run.level_id]
    ensure(record, 'Abyss progress ledger is missing', ErrorCode.GameConfig)
    if (won === 0 || won === run.challenges.length) {
        delete record.resume
        return null
    }
    const completedHeroes = new Set(run.challenges.slice(0, won).flatMap((x) => x.heros.map((x) => x.hero.hero_guid))),
        challenges = run.challenges.map((part, i) =>
            i < won
                ? structuredClone(part)
                : {
                      ...structuredClone(part),
                      win: false,
                      battle_time: 0,
                      dead_hero_num: 0,
                      heros: part.heros.map((x) => ({
                          ...structuredClone(x),
                          hp: x.hero.hero_guid === '0' ? 0 : heroBattleLimits(run.heroAttrs[x.hero.hero_guid]).hp,
                          pet_hp: x.hero.pet_guid === '0' ? 0 : heroBattleLimits(run.petAttrs[x.hero.pet_guid]).hp,
                      })),
                  },
        ),
        checkpoint = {
            version: 1,
            mode: run.mode,
            level_id: run.level_id,
            rotation_id: run.rotation_id,
            completed_parts: won,
            challenges,
            total_battle_time: challenges.slice(0, won).reduce((sum, x) => sum + x.battle_time, 0),
            dead_hero_ids: run.dead_hero_ids.filter((id) => completedHeroes.has(id)),
            heroes: structuredClone(run.heroes),
            pets: structuredClone(run.pets),
            heroAttrs: structuredClone(run.heroAttrs),
            petAttrs: structuredClone(run.petAttrs),
        }
    record.resume = checkpoint
    record.challenge_list = structuredClone(challenges)
    return checkpoint
}
export function clearAbyssRuntime(c, { checkpoint = true } = {}) {
    const s = c.state,
        run = s.abyssRun
    if (!run) return false
    if (checkpoint) saveAbyssCheckpoint(s)
    // Preserve a known legacy active-run fact before retiring its runtime.
    // Never infer recency from completed-level order or star totals.
    if (s.abyss?.lastChallengeMode === undefined) recordLastAbyssChallengeMode(s, run.mode)
    clearAbyssEnemyPresence(c)
    // Clear the map cache early; the formation tombstone must wait until the
    // real destination WorldMapSync has selected the ordinary client proxy.
    publishAbyssHeroMapElements(c, true)
    const copies = new Set(run.heroes.map((x) => x.guid)),
        restored = run.previous_manager ?? { type: 7, cur_group: 0, src: 0, groups: [] },
        maps = new Set(run.rooms.map((x) => x.map_id))
    s.player.group_mgrs = s.player.group_mgrs.filter((x) => x.type !== 7)
    if (run.previous_manager) s.player.group_mgrs.push(structuredClone(run.previous_manager))
    s.player.heros_info.battle_infos = s.player.heros_info.battle_infos.filter((x) => !copies.has(x.hero_id))
    retireTrialActors(s, [...run.heroes, ...run.pets])
    for (const key of Object.keys(worldView(s) ?? {})) if (maps.has(Number(key.split(':')[0]))) removeWorld(s, key)
    delete s.abyssRun
    delete s.combat
    c.push('SCProtoAbyssDungeonMonsterBuffSync', { buff_ids: [] })
    return { restoredManager: structuredClone(restored), party: run.return_party }
}
// 10006 and 10009 merge by actor GUID. Entry primes both sets of
// copies, while departure only restores the selected world formation.
// A full login still populates the entire roster independently.
export function syncAbyssParty(c) {
    const manager = readFormationManager(c.state)
    if (!manager || c.state.battleHpUnitsVersion !== 1) return syncBattle(c)
    const actorIds = new Set()
    for (const group of manager.groups) {
        if (manager.type !== 7 && group.id !== manager.cur_group) continue
        for (const { hero_id, pet_id } of group.heros) {
            if (hero_id && hero_id !== '0') actorIds.add(hero_id)
            if (pet_id && pet_id !== '0') actorIds.add(pet_id)
        }
    }
    if (!actorIds.size) return syncBattle(c)
    syncBattle(c, { actorIds, refreshActorIds: actorIds })
}
export function publishAbyssExit(c, exit) {
    if (!exit) return false
    c.push('CSProtoSyncPlayerData', { group_mgrs: [exit.restoredManager] })
    pushSceneMode(c)
    restoreDungeonParty(c, exit.party)
    syncAbyssParty(c)
    return true
}
export function retryAbyssRoom(c) {
    const run = requireAbyssRun(c),
        current = run.challenges[run.part_index],
        ids = new Set(current.heros.map((x) => x.hero.hero_guid)),
        priorHeroes = new Set(
            run.challenges.slice(0, run.part_index).flatMap((x) => x.heros.map((x) => x.hero.hero_guid)),
        )
    ensure(
        ['ready', 'running', 'intro', 'won', 'lost'].includes(run.phase) &&
            run.challenges.slice(0, run.part_index).every((x) => x.win),
        'Saved abyss retry phase is invalid',
        ErrorCode.GameConfig,
    )
    invalidateTrackedHeroes(c.state, ids, 'abyss-retry', c.now)
    run.total_battle_time = run.challenges.slice(0, run.part_index).reduce((sum, x) => sum + x.battle_time, 0)
    run.dead_hero_ids = run.dead_hero_ids.filter((id) => priorHeroes.has(id))
    run.challenges = run.challenges.map((x, i) =>
        i < run.part_index
            ? x
            : {
                  ...x,
                  win: false,
                  battle_time: 0,
                  dead_hero_num: 0,
                  heros: x.heros.map((h) => ({
                      ...h,
                      hp: h.hero.hero_guid === '0' ? 0 : heroBattleLimits(run.heroAttrs[h.hero.hero_guid]).hp,
                      pet_hp: h.hero.pet_guid === '0' ? 0 : heroBattleLimits(run.petAttrs[h.hero.pet_guid]).hp,
                  })),
              },
    )
    for (const row of c.state.player.heros_info.battle_infos)
        if (ids.has(row.hero_id)) {
            const max = heroBattleLimits(run.heroAttrs[row.hero_id])
            Object.assign(row, {
                hp: max.hp,
                sp: max.sp,
                alive_state: 0,
                ...(Object.hasOwn(row, 'rescue_val') ? { rescue_val: 0 } : {}),
            })
        }
    run.pet_hp = { ...run.pet_hp }
    for (const row of run.challenges[run.part_index].heros)
        if (row.hero.pet_guid !== '0') run.pet_hp[row.hero.pet_guid] = row.pet_hp
    clearAbyssEnemyPresence({ ...c, push: c.pushBefore ?? c.push })
    run.phase = 'ready'
    run.retry = true
    run.last_transition = 'retry'
    for (const key of [
        'wave_index',
        'wave_objects',
        'completed_objects',
        'scene_objects',
        'real_start_time',
        'end_time',
        'initialized_map',
        'intro',
        'clock_paused_at',
        'clock_paused_seconds',
        'clock_last_report',
    ])
        delete run[key]
    run.task_tags = abyssTaskTags(c.tables, run, c.now)
    const { point } = abyssRoute(abyssTables(c.tables), run.dungeon_id)
    Object.assign(c.state.world, abyssTables(c.tables).position(point))
    const mode = abyssModeRecord(c.state, run.mode, { id: run.rotation_id })
    mode.levels[run.level_id].challenge_list = structuredClone(run.challenges)
    return run
}
