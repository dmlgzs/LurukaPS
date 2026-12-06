import policy from '../configs/character-summon-damage-policy.json' with { type: 'json' }
import { registeredWorldSummonChain } from './damage-owner.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

const maximum = 0xffffffffffffffffn,
    targets = new WeakMap(),
    availability = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    safe = (n) => Number.isSafeInteger(n) && n >= 0
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[character-summon-damage] ' + JSON.stringify({ reason, action: 'preserve-hp-skip-unproven-statistic' }),
        )
    } catch {}
}
function enabled(tables) {
    if (availability.has(tables)) return availability.get(tables)
    const supported =
        policy.enabled === true &&
        policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.condition === 16057 &&
        policy.heroId === 108002 &&
        policy.source === 'current-registered-monster-item-creator-chain' &&
        JSON.stringify(policy.anchorTypes) === '[1,2]' &&
        JSON.stringify(policy.chainTypes) === '[1,2,3]' &&
        policy.actors === 'active-formation-heroes-including-active-trials' &&
        policy.amount === 'accepted-effective-hostile-hp-loss' &&
        policy.history === 'new-accepted-reports-only' &&
        tables.find('common_condition', policy.condition)?.name === policy.conditionName &&
        tables.find('common_condition', policy.condition)?.type === 0 &&
        tables.find('hero', policy.heroId)?.isUsable === 1
    availability.set(tables, supported)
    return supported
}
function progress(state) {
    const ownerId = state.player.basic_info.id,
        row = state.characterSummonDamageProgress
    if (!uint(ownerId) || !ownerId) {
        diagnose('invalid-statistic-owner')
        return null
    }
    if (row === undefined)
        return {
            version: 1,
            ownerId,
            condition: policy.condition,
            heroId: policy.heroId,
            total: '0',
            revision: 0,
            noticeRevision: 0,
        }
    if (
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        row.version !== 1 ||
        row.ownerId !== ownerId ||
        row.condition !== policy.condition ||
        row.heroId !== policy.heroId ||
        typeof row.total !== 'string' ||
        !/^(0|[1-9]\d{0,19})$/.test(row.total) ||
        BigInt(row.total) > maximum ||
        !safe(row.revision) ||
        !safe(row.noticeRevision) ||
        row.noticeRevision > row.revision
    ) {
        diagnose('invalid-committed-damage')
        return null
    }
    return row
}
export function characterSummonDamageRule(tables, tokens) {
    return (
        enabled(tables) &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === policy.condition &&
        uint(tokens[1]) &&
        tokens[1] > 0
    )
}
export function characterSummonDamageValue(tables, state, tokens) {
    if (!characterSummonDamageRule(tables, tokens)) return null
    const row = progress(state)
    if (!row) return null
    const count = BigInt(row.total)
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}
export function characterSummonDamageMatcher(c) {
    if (!enabled(c.tables) || c.state.sharedTeamRun || c.state.combat?.npcDuel) return () => false
    let heroes
    return (source) => {
        try {
            const chain = registeredWorldSummonChain(c, source)
            if (
                !chain ||
                chain.nodes.some((node) => !policy.chainTypes.includes(node.type)) ||
                !chain.nodes.some((node) => policy.anchorTypes.includes(node.type))
            )
                return false
            for (const node of chain.nodes) {
                if (node.type === 1 && !c.tables.find('enemy', node.configId)) return false
                if (node.type === 2 && !c.tables.find('battlefield_item', node.configId)) return false
            }
            if (!heroes) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((g) => g.id === manager.cur_group),
                    ids = new Set(group?.heros.map((slot) => slot.hero_id) ?? [])
                heroes = new Map()
                for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
                    if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero.conf_id)
            }
            // Stop at the actual terminal creator. Never follow an ordinary pet's
            // assigned hero_id or a generic entity.owner_id into a character.
            return heroes.get(chain.owner) === policy.heroId
        } catch {
            diagnose('current-creator-source-unavailable')
            return false
        }
    }
}
function milestones(tables) {
    if (!targets.has(tables)) {
        const values = new Set()
        for (const row of tables.get('achievement'))
            for (const leaf of finishConditionLeaves(row.finishCondition))
                if (characterSummonDamageRule(tables, leaf)) values.add(BigInt(leaf[1]))
        targets.set(tables, [...values])
    }
    return targets.get(tables)
}
export function recordCharacterSummonDamage(c, amount) {
    if (
        !enabled(c.tables) ||
        c.state.sharedTeamRun ||
        c.state.combat?.npcDuel ||
        typeof amount !== 'bigint' ||
        amount <= 0n
    )
        return false
    const saved = progress(c.state)
    if (!saved || saved.revision === Number.MAX_SAFE_INTEGER) return false
    const before = BigInt(saved.total),
        next = before + amount > maximum ? maximum : before + amount
    if (next === before) return false
    let notify = false
    try {
        notify = milestones(c.tables).some((target) => before < target && next >= target)
    } catch {
        diagnose('current-targets-unavailable')
    }
    c.state.characterSummonDamageProgress = {
        ...saved,
        total: String(next),
        revision: saved.revision + 1,
        noticeRevision: saved.noticeRevision + Number(notify),
        last: { map_id: c.state.world.map_id, amount: String(next - before), time: c.now },
    }
    return true
}
