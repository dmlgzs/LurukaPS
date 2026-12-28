import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { combatEntityStates } from './combat-enemy-lifecycle.js'

export const CULT_SCORE_MODEL = 'hp-percent-v1'
export const CULT_SCORE_TAG = 2900
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

// RuntimeData.GetSubRank accepts equality, while GetDataByTotalAttr
// advances the point multiplier only above the threshold. Both use
// the current activity's rows and the attributes before trial rewards.
export function cultAttributeRank(tables, systemId, attributes) {
    const total = attributes.reduce((sum, attr) => sum + attr.attr_value, 0)
    let rank = 1,
        rateRow
    for (const row of tables.get('game_events_cul_rank')) {
        if (row.systemid !== systemId || row.needTotalAttr > total) continue
        rank = Math.max(rank, row.rank)
        if (
            (row.needTotalAttr === 0 || row.needTotalAttr < total) &&
            (!rateRow || row.needTotalAttr > rateRow.needTotalAttr)
        )
            rateRow = row
    }
    ensure(
        uint(total) && uint(rank) && uint(rateRow?.coefficient) && rateRow.coefficient > 0,
        'Cultivation score rank configuration unavailable',
        ErrorCode.ActivityInvalidGrowUpConf,
    )
    return { rank, coefficient: rateRow.coefficient }
}

export function cultMemberScore(tables, member, wave) {
    if (member.captured) return 0
    const type = tables.find('enemy', member.config_id)?.enemyType,
        dead = member.hp === 0 && member.alive_state === 1
    ensure([1, 2, 3].includes(type), 'Unknown cultivation scoring enemy type', ErrorCode.GameConfig)
    if (type === 3) {
        ensure(uint(wave.commonScore), 'Invalid cultivation kill score', ErrorCode.GameConfig)
        return dead ? wave.commonScore : 0
    }
    const prefix = type === 1 ? 'boss' : 'elite',
        kill = wave[prefix + 'Score'],
        coefficient = wave[prefix + 'HpCoefficient']
    ensure(
        uint(kill) &&
            uint(coefficient) &&
            uint(member.hp) &&
            uint(member.max_hp) &&
            member.max_hp > 0 &&
            member.hp <= member.max_hp,
        'Invalid cultivation HP score source',
        ErrorCode.GameConfig,
    )
    // Official9597 samples: floor each actor's lost-HP percentage contribution
    // first; the kill bonus is separate. Aggregate HP covers multiple bars.
    const damage = Number((BigInt(member.max_hp - member.hp) * 100n * BigInt(coefficient)) / BigInt(member.max_hp))
    return damage + (dead ? kill : 0)
}

export function cultBattleScore(tables, state, run, waves, completed) {
    const byObject = new Map()
    let base = 0
    for (const [index, wave] of waves.entries()) {
        for (const id of String(wave.worldMapId).split('|').filter(Boolean).map(Number)) byObject.set(id, wave)
        if (completed(wave, index)) {
            ensure(uint(wave.waveScore), 'Invalid cultivation wave score', ErrorCode.GameConfig)
            base += wave.waveScore
        }
    }
    // Include compact terminal facts after bounded live-cache eviction, but
    // only for the current activation generation and this trial's score rows.
    for (const member of Object.values(combatEntityStates(state.combat))) {
        const wave = byObject.get(member.object_id)
        if (wave) base += cultMemberScore(tables, member, wave)
    }
    return cultScoreWithRate(base, run.score_rate)
}

export function cultScoreWithRate(base, rate) {
    ensure(
        Number.isSafeInteger(base) && base >= 0 && uint(rate),
        'Invalid cultivation score total',
        ErrorCode.GameConfig,
    )
    // Keep the observed ratio-first double arithmetic:2750*(14000/10000)
    // truncates to3849. Integer multiply-first would incorrectly produce3850.
    const score = Math.trunc(base * (rate / 10000))
    ensure(uint(score), 'Cultivation score exceeds wire range', ErrorCode.GameConfig)
    return score
}
