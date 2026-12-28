import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/hero-defeat-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { activeFormationManager } from './trial-actors.js'
import { permanentHeroFavorRecords } from './hero-favor-ownership.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    warned = new Set()
ensure(
    policy.version === 1 &&
        policy.approved === true &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.condition === 15019 &&
        policy.victim === 'any-active-permanent-owned-hero' &&
        policy.event === 'accepted-negative-damage-positive-hp-to-zero' &&
        policy.aggregation === 'per-exact-enemy-configuration' &&
        policy.replay === 'existing-current-generation-and-hurt-receipts' &&
        policy.historyBackfill === false,
    'Invalid hero defeat source policy',
    ErrorCode.GameConfig,
)
function warn(reason, enemyId) {
    const key = `${reason}:${enemyId ?? ''}`
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    console.warn('[hero-defeat] ' + JSON.stringify({ reason, enemyId, action: 'preserve-data-no-invented-defeat' }))
}
function read(state, facts) {
    const key = 'hero-defeat-progress'
    if (facts?.has(key)) return facts.get(key)
    const saved = state.heroDefeatProgress
    let result = saved
    if (saved === undefined) result = { version: 1, counts: {}, revision: 0 }
    else if (
        !object(saved) ||
        saved.version !== 1 ||
        !uint(saved.revision) ||
        !object(saved.counts) ||
        Object.entries(saved.counts).some(
            ([key, n]) => !/^[1-9]\d{0,9}$/.test(key) || !positive(Number(key)) || !uint(n),
        )
    ) {
        warn('unproven-statistics')
        result = null
    }
    facts?.set(key, result)
    return result
}
export function heroDefeatRule(tables, tokens) {
    if (Array.isArray(tokens) && tokens[0] === 13070)
        return (
            tokens.length === 3 &&
            tokens.slice(1).every(positive) &&
            policy.typeCondition?.condition === 13070 &&
            JSON.stringify(policy.typeCondition.supportedTypes) === '[1]' &&
            policy.typeCondition.source === 'current-enemyType-projection-of-accepted-exact-enemy-counts' &&
            policy.typeCondition.supportedTypes.includes(tokens[1]) &&
            tables.find('common_condition', 13070)?.name === 'DefeatedByEnemyInCertainType'
        )
    if (
        !Array.isArray(tokens) ||
        tokens.length !== 3 ||
        tokens[0] !== 15019 ||
        !tokens.slice(1).every(positive) ||
        tables.find('common_condition', 15019)?.name !== 'BeKillByEnemy'
    )
        return false
    // This selector is an exact identity comparison, not an attribute lookup.
    // An unavailable current enemy cannot produce a new trusted death, but
    // does not make known-type OR predicates undefined or authorize an alias.
    if (!tables.find('enemy', tokens[1])) warn('selector-has-no-current-enemy', tokens[1])
    return true
}
export function heroDefeatValue(tables, state, tokens, facts = new Map()) {
    if (!heroDefeatRule(tables, tokens)) return null
    const saved = read(state, facts)
    if (tokens[0] === 13070 && saved) {
        const key = 'hero-defeat-current-type:' + tokens[1]
        if (!facts.has(key)) {
            let total = 0
            for (const [id, count] of Object.entries(saved.counts))
                if (tables.find('enemy', Number(id))?.enemyType === tokens[1])
                    total = Math.min(0xffffffff, total + count)
            facts.set(key, total)
        }
        return facts.get(key)
    }
    return saved ? (saved.counts[tokens[1]] ?? 0) : null
}
export function recordHeroDefeat(c, { heroId, definition, hurt, previousHp, hp }) {
    if (
        !(previousHp > 0 && hp === 0 && Number.isSafeInteger(hurt.hp_change) && hurt.hp_change < 0) ||
        !definition ||
        !positive(definition.config_id) ||
        !positive(definition.pack_id) ||
        !/^[1-9]\d{0,19}$/.test(hurt.from_id)
    )
        return false
    const source = BigInt(hurt.from_id),
        kind = Number(source >> 56n),
        pack = c.tables.find('enemy_pack', definition.pack_id)
    if (
        ![3, 4, 7].includes(kind) ||
        Number(source & 0xffffffffn) !== definition.object_id ||
        Number((source >> 32n) & 0xffffffn) !== definition.slot ||
        !pack ||
        pack.specialCreateType === 1 ||
        (pack.enemyId || pack.id) !== definition.config_id ||
        !c.tables.find('enemy', definition.config_id)
    )
        return false
    const manager = activeFormationManager(c.state),
        formation = Array.isArray(manager?.groups) ? manager.groups.find((g) => g.id === manager.cur_group) : null
    if (!Array.isArray(formation?.heros) || !formation.heros.some((slot) => String(slot.hero_id) === heroId))
        return false
    let owned
    try {
        owned = permanentHeroFavorRecords(c.tables, c.state).some((row) => row.id === heroId)
    } catch {
        warn('unproven-permanent-roster')
        return false
    }
    if (!owned) return false
    const saved = read(c.state)
    if (!saved) return false
    const enemy = definition.config_id,
        count = saved.counts[enemy] ?? 0
    if (count === 0xffffffff) return false
    markAchievementSource(c.state, 'hero-defeat')
    c.state.heroDefeatProgress = {
        ...saved,
        version: 1,
        counts: { ...saved.counts, [enemy]: count + 1 },
        revision: (saved.revision + 1) >>> 0,
        last: {
            source_id: hurt.from_id,
            hero_id: heroId,
            enemy_id: enemy,
            map_id: c.state.world.map_id,
            damage_index: hurt.dmg_inc_id ?? 0,
            time: c.now,
        },
    }
    return true
}
