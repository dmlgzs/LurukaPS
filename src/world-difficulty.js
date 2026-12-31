import { pushEnemyBattleInfo } from './combat-hp-wire.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { taskNodeCompleted } from './tasks.js'
import { worldDifficultyCatalogue, selectedWorldDifficulty } from './world-difficulty-catalogue.js'
import { enemyDefinition } from './enemy-state.js'
import { playerIsInBattle, prohibitInFight, requirePlayerOutOfBattle } from './player-battle-state.js'
import policy from '../configs/world-difficulty-policy.json' with { type: 'json' }

export function ensureWorldDifficulties(tables, state) {
    const model = worldDifficultyCatalogue(tables)
    const ledger = (state.worldDifficulties ??= {})
    ensure(
        ledger && typeof ledger === 'object' && !Array.isArray(ledger),
        'Malformed map difficulty ledger',
        ErrorCode.GameConfig,
    )
    for (const [mapId, levels] of model.maps) {
        const difficulty = selectedWorldDifficulty(tables, state, mapId)
        const saved = (ledger[mapId] ??= { difficulty, redpoints: [] })
        ensure(
            Array.isArray(saved.redpoints) &&
                new Set(saved.redpoints).size === saved.redpoints.length &&
                saved.redpoints.every((level) => Number.isSafeInteger(level) && levels.has(level)),
            'Malformed map difficulty redpoints',
            ErrorCode.GameConfig,
        )
    }
    if (!state.worldDifficultyLegacyImported) {
        const old = state.flags?.worldDifficultyRedPoints
        if (Array.isArray(old) && old.length === 3 && old[2] === 1 && model.maps.get(old[0])?.has(old[1])) {
            const saved = ledger[old[0]]
            if (!saved.redpoints.includes(old[1])) saved.redpoints.push(old[1])
        }
        state.worldDifficultyLegacyImported = true
    }
    return ledger
}

export function worldDifficultyUnlocked(state, row) {
    if (!row.condition) return true
    ensure(/^\d+(#\d+)*$/.test(row.condition), 'Unsupported map difficulty unlock expression', ErrorCode.FunctionClosed)
    const [kind, ...p] = row.condition.split('#').map(Number)
    ensure(p.every(Number.isSafeInteger), 'Malformed map difficulty unlock parameters', ErrorCode.GameConfig)
    if (kind === 2007 && p.length === 1)
        return (state.taskRecords ?? []).some((task) => task.task_id === p[0] && task.count > 0)
    if (kind === 12045 && p.length === 2) return taskNodeCompleted(state, p[0], p[1])
    if (kind === 2004 && p.length === 1) return state.player.basic_info.lv >= p[0]
    ensure(false, 'Map difficulty unlock condition is not implemented', ErrorCode.FunctionClosed)
}

export function worldDifficultySnapshot(tables, state, selection) {
    return projectDifficulty(tables, ensureWorldDifficulties(tables, state), selection)
}

// Requests that just validated and edited this ledger can project it directly.
function projectDifficulty(tables, ledger, selection) {
    return {
        // Current worldMapLvAction recreates itemDic for type0. Login must
        // replace stale cached rows; a selected-map notification only merges.
        send_type: selection === undefined ? 0 : 1,
        infos: (selection ?? [...worldDifficultyCatalogue(tables).maps.keys()]).map((mapId) => ({
            map_id: mapId,
            difficulty: ledger[mapId].difficulty,
            redpoints_info: ledger[mapId].redpoints.map((difficulty) => ({ difficulty, redpoint: true })),
        })),
    }
}

// `force` is an administrative choice of a level that is still locked.
export function switchWorldDifficulty(c, request, { force = false } = {}) {
    const levels = worldDifficultyCatalogue(c.tables).maps.get(request.map_id)
    const row = levels?.get(request.difficulty)
    ensure(row, 'Map difficulty level does not exist', ErrorCode.WorldDifficultyLevelNotExist)
    ensure(!request.redpoints_info?.length, 'Redpoints cannot be changed through difficulty selection')
    const ledger = ensureWorldDifficulties(c.tables, c.state)
    ensure(
        ledger[request.map_id].difficulty !== request.difficulty,
        'Map difficulty is already selected',
        ErrorCode.WorldDifficultyLevelSame,
    )
    ensure(
        force || worldDifficultyUnlocked(c.state, row),
        'Map difficulty prerequisites are not complete',
        ErrorCode.WorldDifficultyNotEnough,
    )
    // PageWorldMapLv.OnClickEnable rejects manual changes during combat.
    // worldMapLvState also sends 11401 on unlock, with the same payload.
    const saved = ledger[request.map_id]
    const selected = selectionHistory(saved)
    if (!force && playerIsInBattle(c.state)) {
        const firstUpgrade =
            policy.inBattle === 'first-selection-of-highest-unlocked-upgrade' &&
            request.difficulty > saved.difficulty &&
            !selected.includes(request.difficulty)
        if (!firstUpgrade) prohibitInFight(c, 1024)
        for (const [level, candidate] of levels)
            if (level > request.difficulty && worldDifficultyUnlocked(c.state, candidate)) prohibitInFight(c, 1024)
    }
    const result = applyDifficulty(c, saved, selected, request.map_id, request.difficulty)
    publishDifficulty(c, ledger, [request.map_id], result)
    return {}
}

function selectionHistory(saved) {
    const selected = saved.selectedLevels ?? []
    ensure(
        Array.isArray(selected) && selected.every((n) => Number.isSafeInteger(n) && n > 0),
        'Invalid map difficulty selection history',
        ErrorCode.GameConfig,
    )
    return selected
}

// 11403 is only sent by the manual "apply to all" button. The automatic
// first-upgrade exception belongs to the single-map request, 11401.
export function switchAllWorldDifficulties(c, { u32: target }) {
    const { maps, rows } = worldDifficultyCatalogue(c.tables)
    ensure(
        rows.some((row) => row.difficultLv === target),
        'Map difficulty level does not exist',
        ErrorCode.WorldDifficultyLevelNotExist,
    )
    requirePlayerOutOfBattle(c, 1024)
    const ledger = ensureWorldDifficulties(c.tables, c.state)
    const changed = []
    const unlocked = new Map()
    let battleUpdate
    let available = false
    for (const [mapId, levels] of maps) {
        // A city's minimum can exceed the requested world level. Do not
        // infer an unlock from merely having a row in the login snapshot.
        const limit = Math.max(target, Math.min(...levels.keys()))
        let level = 0
        for (const [candidate, row] of levels) {
            if (candidate > limit || candidate <= level) continue
            if (!unlocked.has(row.condition)) unlocked.set(row.condition, worldDifficultyUnlocked(c.state, row))
            if (unlocked.get(row.condition)) level = candidate
            if (level === limit) break
        }
        if (!level) continue
        available = true
        const saved = ledger[mapId]
        if (saved.difficulty === level) continue
        const update = applyDifficulty(c, saved, selectionHistory(saved), mapId, level)
        if (update) battleUpdate = update
        changed.push(mapId)
    }
    ensure(available, 'Map difficulty prerequisites are not complete', ErrorCode.WorldDifficultyNotEnough)
    if (changed.length) publishDifficulty(c, ledger, changed, battleUpdate)
    return {}
}

function applyDifficulty(c, saved, selected, mapId, difficulty) {
    const battle = c.state.world.map_id === mapId && c.state.combat?.map_id === mapId ? c.state.combat : null
    const changing = []
    if (battle)
        for (const [id, value] of Object.entries(battle.entities ?? {})) {
            if (!/^\d+$/.test(id) || ![3, 4, 7].includes(Number(BigInt(id) >> 56n))) continue
            const definition = enemyDefinition(c.tables, c.state, id)
            const pack = definition && c.tables.find('enemy_pack', definition.pack_id)
            if (
                !definition ||
                definition.npc_duel ||
                pack?.specialCreateType === 1 ||
                ![1, 4].includes(pack?.levelPolicy)
            )
                continue
            if (value.hp === 0) {
                changing.push({ id, value, dead: true, definition })
                continue
            }
            if (value.hp === undefined) {
                changing.push({ id, value, metadataOnly: true })
                continue
            }
            ensure(
                value.hp > 0 && value.hp <= definition.max_hp,
                'Malformed live enemy HP before difficulty change',
                ErrorCode.GameConfig,
            )
            changing.push({ id, value, oldMax: definition.max_hp })
        }
    saved.selectedLevels = [...new Set([...selected, saved.difficulty, difficulty])]
    saved.difficulty = difficulty
    if (!changing.length) return
    const infos = [],
        definitions = new Map()
    for (const entry of changing) {
        const { id, value } = entry
        if (entry.dead) {
            // Do not rewrite historical levels or resurrect dead/captured units.
            definitions.set(id, entry.definition)
            infos.push({ uuid: id, hp: 0, alive_state: 1, reason: 0 })
            continue
        }
        const saved = { ...value }
        delete saved.level
        battle.entities[id] = saved
        const next = enemyDefinition(c.tables, c.state, id)
        ensure(next, 'Enemy configuration disappeared during difficulty change', ErrorCode.GameConfig)
        if (entry.metadataOnly) {
            Object.assign(saved, {
                max_hp: next.max_hp,
                level: next.level,
                ...(next.hp_phases ? { hp_phases: next.hp_phases } : {}),
            })
            continue // Never spawn or heal a unit from a metadata-only record.
        }
        // Local policy: preserve the remaining HP ratio, rounding upward. The
        // native event rebuilds units, but official HP settlement is unproven.
        const hp = Number((BigInt(value.hp) * BigInt(next.max_hp) + BigInt(entry.oldMax) - 1n) / BigInt(entry.oldMax))
        Object.assign(saved, {
            hp: Math.min(next.max_hp, Math.max(1, hp)),
            max_hp: next.max_hp,
            level: next.level,
            ...(next.hp_phases ? { hp_phases: next.hp_phases } : {}),
        })
        definitions.set(id, next)
        infos.push({ uuid: id, hp: saved.hp, alive_state: saved.alive_state ?? 0, reason: 0 })
    }
    if (infos.length) return { infos, definitions }
}

function publishDifficulty(c, ledger, maps, update) {
    c.pushBefore('SCProtoWorldDifficultyInfo', projectDifficulty(c.tables, ledger, maps))
    if (update) pushEnemyBattleInfo(c, { infos: update.infos }, { before: true, definitions: update.definitions })
}

export function acknowledgeWorldDifficulty(c, request) {
    const values = request.u32s ?? []
    ensure(
        Array.isArray(values) && values.length === 3 && values.every(Number.isSafeInteger),
        'Invalid map difficulty redpoint selection',
    )
    const [mapId, difficulty, action] = values
    ensure(action === 0 || action === 1, 'Invalid map difficulty redpoint action')
    ensure(action === 1, 'Reverse map difficulty redpoint operation is not implemented', ErrorCode.FunctionClosed)
    const row = worldDifficultyCatalogue(c.tables).maps.get(mapId)?.get(difficulty)
    ensure(row, 'Map difficulty level does not exist', ErrorCode.WorldDifficultyLevelNotExist)
    const ledger = ensureWorldDifficulties(c.tables, c.state),
        saved = ledger[mapId]
    // ModuleMapLv.refreshSelected reports the initial selected minimum even
    // before its feature condition is satisfied. This is metadata, not unlock.
    ensure(
        saved.difficulty === difficulty || worldDifficultyUnlocked(c.state, row),
        'Map difficulty prerequisites are not complete',
        ErrorCode.WorldDifficultyNotEnough,
    )
    if (!saved.redpoints.includes(difficulty)) saved.redpoints.push(difficulty)
    c.pushBefore('SCProtoWorldDifficultyInfo', projectDifficulty(c.tables, ledger, [mapId]))
    return {}
}
