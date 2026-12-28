import { markAchievementSource } from './dirty-rows.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

const maximum = 0xffffffffffffffffn,
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    safe = (n) => Number.isSafeInteger(n) && n >= 0

// Shared accepted-amount arithmetic, without changing an existing character's
// ledger identity, source admission, or delayed-save contract.
export function createCharacterAmountProgress({ binding, condition, heroId, stateKey, diagnose }) {
    const targets = new WeakMap()
    function progress(state) {
        const ownerId = state.player.basic_info.id,
            row = state[stateKey]
        if (!uint(ownerId) || !ownerId) {
            diagnose('invalid-statistic-owner')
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
            diagnose('invalid-committed-amount')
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
            diagnose('current-targets-unavailable')
        }
        markAchievementSource(c.state, stateKey)
        c.state[stateKey] = {
            ...saved,
            total: String(next),
            revision: saved.revision + 1,
            noticeRevision: saved.noticeRevision + Number(notify),
            last: { map_id: c.state.world.map_id, amount: String(next - before), time: c.now },
        }
        return true
    }
    return { rule, value, record }
}
