import policy from '../configs/boss-rage-policy.json' with { type: 'json' }
import sources from '../configs/boss-rage-sources.json' with { type: 'json' }
import { observeArtifactSources } from './source-diagnostics.js'
import { readDraftField, markAchievementSource } from './dirty-rows.js'
import { finishConditionLeaves } from './finish-condition-engine.js'
import { findEffect } from './damage-journal.js'
import { combatEnemyRoot, combatEnemyReportIsCurrent } from './combat-enemy-lifecycle.js'
import { boundedSet } from './combat-state.js'
import { combatSessionScope } from './combat-hurt-receipts.js'

observeArtifactSources('boss-rage-sources', sources.sources)
const maximum = 0xffffffffffffffffn,
    uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    positive = (v) => uint(v) && v > 0,
    object = (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    guid = (v) => typeof v === 'string' && /^[1-9]\d{0,19}$/.test(v) && BigInt(v) <= maximum,
    ids = new Set(sources.buffs?.map((row) => row.id)),
    models = new WeakMap(),
    targets = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[boss-rage] ' + JSON.stringify({ reason, action: 'preserve-gameplay-skip-unproven-statistic' }))
    } catch {}
}
function binding(tables) {
    if (models.has(tables)) return models.get(tables)
    const valid =
        policy.version === 1 &&
        policy.enabled === true &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.condition === 16026 &&
        policy.conditionName === 'BossAngry' &&
        policy.bossEnemyType === 1 &&
        policy.source === 'accepted-native-buff-rage-zero-to-positive' &&
        policy.hp === 'aggregate-hp-at-most-configured-percent' &&
        policy.history === 'new-accepted-entries-only' &&
        sources.format === 1 &&
        sources.tag === 203 &&
        ids.size > 0 &&
        ids.size <= 512 &&
        ids.size === sources.buffs.length &&
        sources.buffs.every((row) => positive(row.id) && row.family === 'ConfigTBuffElementParams') &&
        tables.find('common_condition', 16026)?.name === 'BossAngry' &&
        tables.find('common_condition', 16026)?.type === 0
    models.set(tables, valid)
    if (!valid) diagnose('current-rage-source-unavailable')
    return valid
}
export function bossRageRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(positive) &&
        tokens[0] === 16026 &&
        tokens[1] <= 100 &&
        binding(tables)
    )
}
function progress(state) {
    const ownerId = state.player.basic_info.id,
        existing = readDraftField(state, 'bossRageProgress'),
        row =
            existing === undefined
                ? {
                      version: 1,
                      ownerId,
                      buckets: {},
                      revision: 0,
                      noticeRevision: 0,
                  }
                : existing
    if (
        !positive(ownerId) ||
        !object(row) ||
        row.version !== 1 ||
        row.ownerId !== ownerId ||
        !object(row.buckets) ||
        Object.keys(row.buckets).length > 100 ||
        !Number.isSafeInteger(row.revision) ||
        row.revision < 0 ||
        !Number.isSafeInteger(row.noticeRevision) ||
        row.noticeRevision < 0 ||
        row.noticeRevision > row.revision
    ) {
        diagnose('invalid-committed-rage-progress')
        return null
    }
    let total = 0n
    for (const [key, value] of Object.entries(row.buckets)) {
        if (
            !/^[1-9]\d{0,2}$/.test(key) ||
            Number(key) > 100 ||
            typeof value !== 'string' ||
            !/^[1-9]\d{0,19}$/.test(value) ||
            (total += BigInt(value)) > maximum
        ) {
            diagnose('invalid-committed-rage-buckets')
            return null
        }
    }
    return { row, total }
}
function count(row, percent) {
    let result = 0n
    for (const [key, value] of Object.entries(row.buckets)) if (Number(key) <= percent) result += BigInt(value)
    return result
}
export function bossRageValue(tables, state, tokens) {
    if (!bossRageRule(tables, tokens)) return null
    const saved = progress(state)
    if (!saved) return null
    const value = count(saved.row, tokens[1])
    return Number(value > 0xffffffffn ? 0xffffffffn : value)
}
function milestones(tables) {
    if (!targets.has(tables))
        targets.set(
            tables,
            tables
                .get('achievement')
                .flatMap((row) =>
                    finishConditionLeaves(row.finishCondition).filter((leaf) => bossRageRule(tables, leaf)),
                ),
        )
    return targets.get(tables)
}
const activeRage = (row) => row && row.op !== 7 && row.op !== 2 && ids.has(row.buff?.cfg_id)
export const bossRageCandidate = (e) => [1, 10].includes(e.op) && ids.has(e.buff?.cfg_id)
// Called after canonical effect storage has accepted the add. Buff execution,
// not layer count or an arbitrary tag on another element family, owns isRage.
export function recordBossRage(c, e, previous, baseTime) {
    if (!bossRageCandidate(e) || c.state.sharedTeamRun || c.state.combat?.npcDuel) return false
    let plan
    try {
        if (!binding(c.tables)) return false
        const battle = c.state.combat,
            id = e.tar_id,
            enemy = battle?.entities?.[id],
            activation = battle?.enemyActivations?.[combatEnemyRoot(id)],
            pack = c.tables.find('enemy_pack', enemy?.pack_id),
            eventTime = e.verify_info?.op_time ?? baseTime
        if (
            battle?.map_id !== c.state.world.map_id ||
            !guid(id) ||
            !guid(e.uniqueId) ||
            !activation?.active ||
            !positive(activation.generation) ||
            !positive(battle.runtimeEpoch) ||
            !guid(eventTime) ||
            !combatEnemyReportIsCurrent(c.state, id, eventTime) ||
            !positive(enemy?.hp) ||
            !positive(enemy.max_hp) ||
            enemy.hp > enemy.max_hp ||
            enemy.captured ||
            !pack ||
            pack.ECampType === 2 ||
            pack.specialCreateType === 1 ||
            (pack.enemyId || pack.id) !== enemy.config_id ||
            c.tables.find('enemy', enemy.config_id)?.enemyType !== policy.bossEnemyType ||
            activeRage(previous)
        )
            return false
        if (findEffect(battle, (row) => row.tar_id === id && row.uniqueId !== e.uniqueId && activeRage(row)))
            return false
        const storedReceipts = readDraftField(battle, 'bossRageReceipts'),
            receipts = storedReceipts === undefined ? {} : storedReceipts,
            scope = `${combatSessionScope(c)}:${battle.runtimeEpoch}:${activation.generation}:${id}`
        if (
            !object(receipts) ||
            Object.keys(receipts).length > 512 ||
            !Object.values(receipts).every((value) => typeof value === 'string' && value.length <= 160)
        ) {
            diagnose('invalid-current-rage-receipts')
            return false
        }
        if (receipts[e.uniqueId] === scope) return false
        const saved = progress(c.state)
        if (!saved || saved.total === maximum || saved.row.revision === Number.MAX_SAFE_INTEGER) return false
        const bucket = Number((BigInt(enemy.hp) * 100n + BigInt(enemy.max_hp) - 1n) / BigInt(enemy.max_hp)),
            notice = milestones(c.tables).some(
                ([, percent, need]) => bucket <= percent && count(saved.row, percent) === BigInt(need) - 1n,
            ),
            nextReceipts = { ...receipts }
        boundedSet(nextReceipts, e.uniqueId, scope, 512)
        plan = {
            receipts: nextReceipts,
            row: {
                ...saved.row,
                buckets: { ...saved.row.buckets, [bucket]: String(BigInt(saved.row.buckets[bucket] ?? '0') + 1n) },
                revision: saved.row.revision + 1,
                noticeRevision: saved.row.noticeRevision + Number(notice),
                last: {
                    target: id,
                    uid: e.uniqueId,
                    hp: enemy.hp,
                    maxHp: enemy.max_hp,
                    generation: activation.generation,
                    map_id: c.state.world.map_id,
                    time: c.now,
                },
            },
        }
    } catch {
        diagnose('current-rage-transition-unavailable')
        return false
    }
    markAchievementSource(c.state, 'boss-rage')
    c.state.bossRageProgress = plan.row
    c.state.combat.bossRageReceipts = plan.receipts
    return true
}
