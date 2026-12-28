import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/boss-low-hp-policy.json' with { type: 'json' }
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    guid = (v) => typeof v === 'string' && /^[1-9]\d{0,19}$/.test(v) && BigInt(v) <= 0xffffffffffffffffn,
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn('[boss-low-hp] ' + JSON.stringify({ reason, action: 'keep-gameplay-skip-unproven-statistic' }))
}
function enabled() {
    return (
        policy.version === 1 &&
        policy.enabled === true &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.condition === 16072 &&
        policy.bossEnemyType === 1 &&
        policy.source === 'accepted-owned-negative-hurt-positive-boss-hp-to-zero' &&
        policy.subjects === 'current-formation-permanent-or-trial-heroes' &&
        policy.clock === 'after-all-accepted-hurt-rows-in-report' &&
        policy.comparison === 'one-alive-hero-strictly-below-configured-percent' &&
        policy.historyBackfill === false
    )
}
function progress(state) {
    const ownerId = state.player.basic_info.id,
        row = state.bossLowHpProgress
    if (!positive(ownerId)) return null
    if (row === undefined) return { version: 1, ownerId, revision: 0, best: null }
    const best = row?.best
    if (
        !object(row) ||
        row.version !== 1 ||
        row.ownerId !== ownerId ||
        !Number.isSafeInteger(row.revision) ||
        row.revision < 0 ||
        (best !== null &&
            (!object(best) ||
                !positive(best.hp) ||
                !positive(best.maxHp) ||
                best.hp > best.maxHp ||
                !positive(best.enemyId) ||
                !positive(best.mapId) ||
                !guid(best.heroGuid) ||
                !guid(best.bossGuid) ||
                !Number.isSafeInteger(best.time) ||
                best.time <= 0))
    ) {
        diagnose('invalid-committed-victory')
        return null
    }
    return row
}
export function bossLowHpRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 16072 &&
        positive(tokens[1]) &&
        tokens[1] <= 100 &&
        tables.find('common_condition', 16072)?.name === 'KillBossInLowHP'
    )
}
export function bossLowHpValue(tables, state, tokens) {
    if (!bossLowHpRule(tables, tokens)) return null
    const row = progress(state)
    if (!row) return null
    return Number(!!row.best && BigInt(row.best.hp) * 100n < BigInt(row.best.maxHp) * BigInt(tokens[1]))
}
// The caller supplies only accepted owned negative-HP alive->dead edges from
// this report, never old corpse IDs, StoryKill or a reported cur_hp snapshot.
// Settle after all rows so a later hero death/heal in the same report is seen.
export function settleLowHpBossDeaths(c, dead, limits) {
    if (
        !dead?.size ||
        !enabled() ||
        c.state.sharedTeamRun ||
        c.state.combat?.npcDuel ||
        c.state.combat?.map_id !== c.state.world.map_id
    )
        return false
    try {
        // Ordinary enemy deaths never need a roster scan or module rebuild.
        let target
        for (const id of dead) {
            const enemy = c.state.combat.entities[id],
                pack = c.tables.find('enemy_pack', enemy?.pack_id)
            if (
                guid(id) &&
                enemy?.hp === 0 &&
                enemy.alive_state === 1 &&
                !enemy.captured &&
                !enemy.npc_duel &&
                pack &&
                pack.ECampType !== 2 &&
                pack.specialCreateType !== 1 &&
                (pack.enemyId || pack.id) === enemy.config_id &&
                c.tables.find('enemy', enemy.config_id)?.enemyType === policy.bossEnemyType
            ) {
                target = { id, enemy }
                break
            }
        }
        if (!target) return false
        const manager = activeFormationManager(c.state),
            group = manager?.groups.find((r) => r.id === manager.cur_group),
            ids = group?.heros?.map((r) => r.hero_id).filter((id) => id && id !== '0')
        if (!ids?.length || ids.length !== new Set(ids).size) return false
        const heroes = [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)],
            vitals = c.state.player.heros_info.battle_infos,
            alive = []
        for (const id of ids) {
            const owned = heroes.filter((h) => h.guid === id),
                rows = vitals.filter((h) => h.hero_id === id),
                row = rows[0]
            if (
                !guid(id) ||
                owned.length !== 1 ||
                rows.length !== 1 ||
                !uint(row.hp) ||
                ![0, 1, 2].includes(row.alive_state) ||
                row.hp > 0 !== (row.alive_state === 0)
            ) {
                diagnose('unproven-current-formation-vitals')
                return false
            }
            if (row.hp > 0) alive.push(row)
        }
        if (alive.length !== 1) return false
        const survivor = alive[0],
            maxHp = limits(survivor.hero_id)?.hp
        if (!positive(maxHp) || survivor.hp > maxHp) return false
        const old = progress(c.state)
        if (
            !old ||
            old.revision === Number.MAX_SAFE_INTEGER ||
            (old.best && BigInt(old.best.hp) * BigInt(maxHp) <= BigInt(survivor.hp) * BigInt(old.best.maxHp))
        )
            return false
        markAchievementSource(c.state, 'boss-low-hp')
        c.state.bossLowHpProgress = {
            ...old,
            revision: old.revision + 1,
            best: {
                hp: survivor.hp,
                maxHp,
                heroGuid: survivor.hero_id,
                bossGuid: target.id,
                enemyId: target.enemy.config_id,
                mapId: c.state.world.map_id,
                time: c.now,
            },
        }
        return true
    } catch {
        diagnose('current-victory-source-unavailable')
        return false
    }
}
