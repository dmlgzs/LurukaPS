import { registeredWorldSummonChain } from './damage-owner.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

const maximum = 0xffffffffffffffffn,
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    safe = (n) => Number.isSafeInteger(n) && n >= 0,
    warned = new Set()
function diagnose(condition, reason) {
    const key = condition + ':' + reason
    if (warned.has(key)) return
    warned.add(key)
    try {
        console.warn(
            '[character-damage] ' +
                JSON.stringify({ condition, reason, action: 'preserve-hp-skip-unproven-statistic' }),
        )
    } catch {}
}

// Keep each existing ledger's identity and shape. Sharing arithmetic and the
// source matcher does not migrate historical data between characters.
export function createCharacterDamageSource(policy, definition) {
    const availability = new WeakMap(),
        targets = new WeakMap(),
        { condition, conditionName, heroId, stateKey, sourceKey } = definition
    function binding(tables) {
        if (availability.has(tables)) return availability.get(tables)
        let anchor = null
        try {
            const valid =
                policy.enabled === true &&
                policy.version === 1 &&
                policy.origin === 'LOCAL' &&
                policy.officiallyVerified === false &&
                policy.condition === condition &&
                policy.heroId === heroId &&
                policy.conditionName === conditionName &&
                policy.source === definition.source &&
                JSON.stringify(policy.anchorTypes) === JSON.stringify(definition.anchorTypes) &&
                JSON.stringify(policy.chainTypes) === '[1,2,3]' &&
                policy.actors === 'active-formation-heroes-including-active-trials' &&
                policy.amount === 'accepted-effective-hostile-hp-loss' &&
                policy.history === 'new-accepted-reports-only' &&
                tables.find('common_condition', condition)?.name === conditionName &&
                tables.find('common_condition', condition)?.type === 0 &&
                tables.find('hero', heroId)?.isUsable === 1
            if (valid)
                anchor = definition.resolveAnchor
                    ? definition.resolveAnchor(tables, policy)
                    : (nodes) => nodes.some((node) => policy.anchorTypes.includes(node.type))
        } catch {
            diagnose(condition, 'current-source-binding-unavailable')
        }
        if (typeof anchor !== 'function') {
            diagnose(condition, 'unsupported-or-ambiguous-source-model')
            anchor = null
        }
        availability.set(tables, anchor)
        return anchor
    }
    function progress(state) {
        const ownerId = state.player.basic_info.id,
            row = state[stateKey]
        if (!uint(ownerId) || !ownerId) {
            diagnose(condition, 'invalid-statistic-owner')
            return null
        }
        if (row === undefined)
            return { version: 1, ownerId, condition, heroId, total: '0', revision: 0, noticeRevision: 0 }
        if (
            !row ||
            typeof row !== 'object' ||
            Array.isArray(row) ||
            row.version !== 1 ||
            row.ownerId !== ownerId ||
            row.condition !== condition ||
            row.heroId !== heroId ||
            typeof row.total !== 'string' ||
            !/^(0|[1-9]\d{0,19})$/.test(row.total) ||
            BigInt(row.total) > maximum ||
            !safe(row.revision) ||
            !safe(row.noticeRevision) ||
            row.noticeRevision > row.revision
        ) {
            diagnose(condition, 'invalid-committed-damage')
            return null
        }
        return row
    }
    const rule = (tables, tokens) =>
        !!binding(tables) &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === condition &&
        uint(tokens[1]) &&
        tokens[1] > 0
    const value = (tables, state, tokens) => {
        if (!rule(tables, tokens)) return null
        const row = progress(state)
        if (!row) return null
        const count = BigInt(row.total)
        return Number(count > 0xffffffffn ? 0xffffffffn : count)
    }
    function milestones(tables) {
        if (!targets.has(tables)) {
            const values = new Set()
            for (const row of tables.get('achievement'))
                for (const leaf of finishConditionLeaves(row.finishCondition))
                    if (rule(tables, leaf)) values.add(BigInt(leaf[1]))
            targets.set(tables, [...values])
        }
        return targets.get(tables)
    }
    function record(c, amount) {
        if (
            !binding(c.tables) ||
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
            diagnose(condition, 'current-targets-unavailable')
        }
        c.state[stateKey] = {
            ...saved,
            total: String(next),
            revision: saved.revision + 1,
            noticeRevision: saved.noticeRevision + Number(notify),
            last: { map_id: c.state.world.map_id, amount: String(next - before), time: c.now },
        }
        return true
    }
    return Object.freeze({ condition, heroId, stateKey, sourceKey, binding, rule, value, record })
}

// Both current sources are disjoint by hero. Resolve the live creator chain
// and active roster only once per hurt, rather than once per achievement.
export function characterDamageSourceMatcher(c, programs) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return () => 0
    let heroes, byHero
    return (source) => {
        try {
            const chain = registeredWorldSummonChain(c, source)
            if (
                !chain ||
                chain.nodes.some((node) => ![1, 2, 3].includes(node.type)) ||
                !chain.nodes.some((node) => node.type === 1 || node.type === 2)
            )
                return 0
            for (const node of chain.nodes) {
                if (node.type === 1 && !c.tables.find('enemy', node.configId)) return 0
                if (node.type === 2 && !c.tables.find('battlefield_item', node.configId)) return 0
            }
            if (!byHero) {
                byHero = new Map()
                for (const program of programs) if (program.binding(c.tables)) byHero.set(program.heroId, program)
            }
            if (!heroes) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((g) => g.id === manager.cur_group),
                    ids = new Set(group?.heros.map((slot) => slot.hero_id) ?? [])
                heroes = new Map()
                for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
                    if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero.conf_id)
            }
            const program = byHero.get(heroes.get(chain.owner))
            return program?.binding(c.tables)?.(chain.nodes) ? program.condition : 0
        } catch {
            diagnose(0, 'current-creator-source-unavailable')
            return 0
        }
    }
}
