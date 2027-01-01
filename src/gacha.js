import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff
function tableIndex(tables, name, key) {
    const rows = tables.get(name),
        result = new Map()
    for (const row of rows) {
        ensure(uint(row[key]) && row[key] > 0 && !result.has(row[key]), `Invalid ${name} key`, ErrorCode.GameConfig)
        result.set(row[key], row)
    }
    return result
}
// 旧版已领取标志至少证明领过一次，即使导入时缺失的次数字段被展开为零。
export const selfChooseClaimed = (pool) =>
    Math.max(pool.received_self_choose_count ?? 0, pool.received_self_choose ? 1 : 0)
// 按累计抽数计算已获得的自选次数：首次需 selfChoose 抽，之后每 selfChooseLoop 抽再得 1 次。
export function selfChooseEarned(drawCount, config) {
    if (drawCount < config.selfChoose) return 0
    const loop = config.selfChooseLoop ?? 0
    return 1 + (loop > 0 ? Math.floor((drawCount - config.selfChoose) / loop) : 0)
}
export class GachaCatalog {
    constructor(tables) {
        this.tables = tables
        this.pools = tableIndex(tables, 'gacha', 'gachaId')
        this.types = tableIndex(tables, 'gacha_type', 'id')
        this.guarantees = tableIndex(tables, 'gacha_guarantee', 'guaranteeId')
        this.probabilities = tableIndex(tables, 'gacha_prob_list', 'probList')
    }
    configuration(id) {
        const row = this.pools.get(id)
        ensure(row, 'Gacha pool configuration unavailable', ErrorCode.GameConfig)
        ensure(
            this.types.has(row.gachaType) && this.probabilities.has(row.probList),
            'Gacha pool references unavailable configuration',
            ErrorCode.GameConfig,
        )
        return row
    }
    rules(row) {
        const ids = String(row.guaranteeId || '')
            .split('|')
            .filter(Boolean)
            .map(Number)
        ensure(
            new Set(ids).size === ids.length && ids.every((id) => this.guarantees.has(id)),
            'Gacha guarantee configuration unavailable',
            ErrorCode.GameConfig,
        )
        return ids.map((id) => this.guarantees.get(id))
    }
    state(state, row) {
        const ledger = (state.gacha ??= { pools: {}, history: [], nextRecordId: '1' })
        ensure(
            ledger && typeof ledger === 'object' && !Array.isArray(ledger),
            'Invalid saved gacha ledger',
            ErrorCode.GameConfig,
        )
        ledger.pools ??= {}
        ensure(
            typeof ledger.pools === 'object' && !Array.isArray(ledger.pools),
            'Invalid saved gacha pool ledger',
            ErrorCode.GameConfig,
        )
        const entry = (ledger.pools[row.gachaId] ??= {
            gacha_pool: {
                pool_id: row.gachaId,
                pool_draw_count: 0,
                last_gacha_time: '0',
                triggered_special_rules: [],
                received_stage_count: 0,
                draw_up_hero_count: 0,
                received_up_count: 0,
                received_self_choose: false,
                aimed_item_ids: [],
            },
            pity: [],
        })
        ensure(
            entry && typeof entry === 'object' && !Array.isArray(entry),
            'Invalid saved gacha pool entry',
            ErrorCode.GameConfig,
        )
        return entry
    }
    // Storage and the claim handler use stepStage. The UI compares the
    // wire field with stepCount (draws), both on login and after a claim.
    receivedStageDraws(group, stage) {
        if (!group || !stage) return 0
        if (!this.stageDraws) {
            const counts = new Map()
            for (const row of this.tables.get('gacha_step')) {
                const key = row.stepId + ':' + row.stepStage
                counts.set(key, counts.has(key) ? null : row.stepCount)
            }
            this.stageDraws = counts
        }
        const draws = this.stageDraws.get(group + ':' + stage)
        ensure(uint(draws) && draws > 0, 'Gacha stage receipt has no unique threshold', ErrorCode.GameConfig)
        return draws
    }
    snapshot(state, id) {
        const row = this.configuration(id),
            entry = this.state(state, row),
            pool = entry.gacha_pool
        ensure(
            pool &&
                pool.pool_id === id &&
                ['pool_draw_count', 'received_stage_count', 'draw_up_hero_count', 'received_up_count'].every((key) =>
                    uint(pool[key]),
                ) &&
                typeof pool.received_self_choose === 'boolean' &&
                (pool.received_self_choose_count === undefined || uint(pool.received_self_choose_count)),
            'Invalid saved gacha counters',
            ErrorCode.GameConfig,
        )
        ensure(
            /^\d+$/.test(String(pool.last_gacha_time)) && BigInt(pool.last_gacha_time) <= 0xffffffffffffffffn,
            'Invalid saved gacha time',
            ErrorCode.GameConfig,
        )
        for (const key of ['triggered_special_rules', 'aimed_item_ids'])
            ensure(
                Array.isArray(pool[key]) && pool[key].every(uint) && new Set(pool[key]).size === pool[key].length,
                'Invalid saved gacha selection',
                ErrorCode.GameConfig,
            )
        ensure(
            Array.isArray(entry.pity) &&
                entry.pity.every((item) => item && typeof item === 'object') &&
                new Set(entry.pity.map((item) => item.pity_id)).size === entry.pity.length &&
                entry.pity.every(
                    (item) => uint(item.pity_id) && uint(item.pity_count) && typeof item.is_completed === 'boolean',
                ),
            'Invalid saved gacha pity',
            ErrorCode.GameConfig,
        )
        const pity = this.rules(row).map((rule) => {
            let saved = entry.pity.find((item) => item.pity_id === rule.guaranteeId)
            if (!saved) {
                saved = { pity_id: rule.guaranteeId, pity_count: 0, is_completed: false }
                entry.pity.push(saved)
            }
            return { ...saved }
        })
        const claimed = row.selfChoose > 0 ? selfChooseClaimed(pool) : undefined
        return {
            gacha_pool: {
                ...pool,
                received_stage_count: this.receivedStageDraws(row.stepId, pool.received_stage_count),
                // 只有配置了自选的卡池才下发已领次数，其余卡池保持原有字段。
                ...(claimed === undefined
                    ? {}
                    : { received_self_choose_count: claimed, received_self_choose: claimed > 0 }),
                triggered_special_rules: [...pool.triggered_special_rules],
                aimed_item_ids: [...pool.aimed_item_ids],
            },
            pity,
        }
    }
}
