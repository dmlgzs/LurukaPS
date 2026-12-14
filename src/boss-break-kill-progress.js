import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/boss-break-kill-policy.json' with { type: 'json' }
import { serverBreakSnapshot } from './combat-break.js'

const maximum = 0xffffffffffffffffn,
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[boss-break-kill] ' + JSON.stringify({ reason, action: 'keep-gameplay-skip-unproven-statistic' }))
    } catch {}
}
function enabled() {
    return (
        policy.version === 1 &&
        policy.enabled === true &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.condition === 15050 &&
        policy.bossEnemyType === 1 &&
        JSON.stringify(policy.breakStates) === '[1,2]' &&
        policy.clock === 'existing-server-break-snapshot-at-accepted-death' &&
        policy.source === 'accepted-owned-negative-hurt-positive-boss-hp-to-zero' &&
        policy.historyBackfill === false
    )
}
function progress(state) {
    const root = state.bossBreakKillProgress
    if (root === undefined) return { version: 1, revision: 0, count: '0' }
    if (
        !root ||
        typeof root !== 'object' ||
        Array.isArray(root) ||
        root.version !== 1 ||
        !Number.isSafeInteger(root.revision) ||
        root.revision < 0 ||
        typeof root.count !== 'string' ||
        !/^(0|[1-9]\d{0,19})$/.test(root.count) ||
        BigInt(root.count) > maximum
    ) {
        diagnose('invalid-committed-count')
        return null
    }
    return root
}
export function bossBreakKillRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens.every(uint) &&
        tokens[0] === 15050 &&
        tokens[1] > 0 &&
        tables.find('common_condition', 15050)?.name === 'BossBreakKill'
    )
}
export function bossBreakKillValue(tables, state, tokens) {
    if (!bossBreakKillRule(tables, tokens)) return null
    const root = progress(state)
    if (!root) return null
    const count = BigInt(root.count)
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}
// Called inside the accepted alive->dead branch, BEFORE publishing the death
// terminal or replacing the live entity. Reading an existing Break snapshot
// here retains generation, pause/combine holds and actual expiry semantics.
export function recordBossBreakKill(c, { definition, hurt, previousHp, hp, ownedSource }) {
    if (
        !enabled() ||
        c.state.sharedTeamRun ||
        c.state.combat?.npcDuel ||
        definition?.npc_duel ||
        c.state.combat?.map_id !== c.state.world.map_id ||
        !ownedSource ||
        !(previousHp > 0 && hp === 0) ||
        !Number.isSafeInteger(hurt?.hp_change) ||
        hurt.hp_change >= 0
    )
        return false
    try {
        const pack = c.tables.find('enemy_pack', definition?.pack_id),
            enemy = c.tables.find('enemy', definition?.config_id)
        if (
            !pack ||
            pack.specialCreateType === 1 ||
            pack.ECampType === 2 ||
            (pack.enemyId || pack.id) !== enemy?.id ||
            enemy.enemyType !== policy.bossEnemyType
        )
            return false
        // Native DamageRecord.isBreak is controlProperty.inWeakState, but the
        // C2S flag alone is not authority. Small Break states3/4 do not qualify.
        const view = serverBreakSnapshot(c, hurt.tar_id)
        if (!view || !policy.breakStates.includes(view.weak_state)) return false
        const root = progress(c.state)
        if (!root || root.revision === Number.MAX_SAFE_INTEGER || BigInt(root.count) === maximum) return false
        markAchievementSource(c.state, 'boss-break-kill')
        c.state.bossBreakKillProgress = {
            ...root,
            revision: root.revision + 1,
            count: String(BigInt(root.count) + 1n),
        }
        return true
    } catch {
        diagnose('current-death-break-source-unavailable')
        return false
    }
}
