import policy from '../configs/growup-shop-availability-local.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const caches = new WeakMap()
export function localGrowupShopTypes(tables, g, id) {
    const source = policy.systems[id]
    if (!source) return []
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = new Map()))
    if (!cache.has(id)) {
        const config = tables.get('game_events_cul').find((row) => row.Id === id),
            scenarios = source.scenarioDays ?? [],
            starts = tables.get('game_events_cul_starting').filter((row) => row.systemId === id),
            subtypes = new Set(
                tables
                    .get('game_events_cul_goodstype')
                    .filter((row) => row.systemId === id)
                    .map((row) => row.id),
            ),
            uint = (n) => Number.isSafeInteger(n) && n > 0,
            valid = (row) => Array.isArray(row.subtypes) && row.subtypes.every((value) => subtypes.has(value))
        ensure(
            config &&
                policy.version === 1 &&
                policy.humanApproved &&
                Array.isArray(source.days) &&
                source.days.every((row) => uint(row.minimumDay) && valid(row)) &&
                Array.isArray(source.examinations) &&
                Array.isArray(scenarios) &&
                scenarios.every(
                    (row) =>
                        uint(row.minimumDay) &&
                        Number.isSafeInteger(row.difficulty) &&
                        row.difficulty >= 0 &&
                        valid(row) &&
                        Array.isArray(row.startingIds) &&
                        row.startingIds.length > 0 &&
                        row.startingIds.every((startingId) =>
                            starts.some(
                                (start) => start.startingId === startingId && start.difficult === row.difficulty,
                            ),
                        ),
                ) &&
                source.examinations.every(
                    (row) =>
                        uint(row.phase) &&
                        row.phase <= 3 &&
                        valid(row) &&
                        Array.from({ length: row.phase }, (_, i) => config[`trainingDayNum${i + 1}`]).every(uint),
                ),
            'LOCAL cultivation shop availability is malformed',
            ErrorCode.GameConfig,
        )
        cache.set(id, {
            days: source.days,
            scenarios,
            examinations: source.examinations.map((row) => ({
                ...row,
                lastDay: Array.from({ length: row.phase }, (_, i) => config[`trainingDayNum${i + 1}`]).reduce(
                    (a, b) => a + b,
                    0,
                ),
            })),
        })
    }
    const schedule = cache.get(id)
    return [
        ...schedule.days.filter((row) => g.cur_growup_stage >= row.minimumDay),
        ...schedule.scenarios.filter(
            (row) =>
                g.cur_growup_stage >= row.minimumDay &&
                row.difficulty === (g.cur_starting_difficult_lv ?? 0) &&
                row.startingIds.includes(g.cur_starting_id),
        ),
        ...schedule.examinations.filter((row) => g.cur_stage > row.phase && g.cur_growup_stage > row.lastDay),
    ].flatMap((row) => row.subtypes)
}
