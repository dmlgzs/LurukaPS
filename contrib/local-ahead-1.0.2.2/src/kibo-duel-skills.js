import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// 1.0.2.2 ships no kibo_duel_skill table. The trainer skill catalogue is the
// common pool in game plus each duel's own skillList; area-level unlock cells
// are empty in this client version.
function ids(value, message) {
    const result = []
    for (const token of String(value ?? '')
        .split('|')
        .filter(Boolean)) {
        const id = Number(token)
        ensure(Number.isSafeInteger(id) && id > 0, message, ErrorCode.GameConfig)
        result.push(id)
    }
    return result
}

function commonPool(tables) {
    const row = tables.get('game').find((row) => row.title === 'KIBO_DUEL_CHAR_COMMONSKILL_POOL')
    ensure(row, 'Duel common skill pool is missing', ErrorCode.GameConfig)
    const pool = ids(row.value, 'Invalid duel common skill pool')
    ensure(pool.length, 'Duel common skill pool is empty', ErrorCode.GameConfig)
    return pool
}

export function duelCommonSkillIds(tables) {
    return new Set(commonPool(tables))
}

export function duelConfiguredSkillIds(tables) {
    const result = new Set(commonPool(tables))
    for (const row of tables.get('kibo_duel'))
        for (const id of ids(row.skillList, 'Invalid duel skill list')) result.add(id)
    return result
}

export function duelAreaUnlockedSkillIds(tables, state) {
    const unlocked = new Set()
    for (const area of tables.get('kibo_duel_area_type')) {
        const level = state.kiboDuelAreas?.[area.Id]?.lvl ?? 1
        ensure(Number.isSafeInteger(level) && level >= 1, 'Invalid duel area level', ErrorCode.GameConfig)
        for (const row of tables.get('kibo_duel_area_level'))
            if (row.areaType === area.Id && row.level <= level)
                for (const id of ids(row.kiboDuelSkill, 'Invalid duel area skill unlock')) {
                    ensure(
                        tables.find('skill', id),
                        'Duel area skill unlock is not a client skill',
                        ErrorCode.GameConfig,
                    )
                    unlocked.add(id)
                }
    }
    return unlocked
}
