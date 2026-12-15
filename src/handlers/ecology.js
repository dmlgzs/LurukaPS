import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { advanceEcology, sweepExpiredEcology } from '../ecology-progress.js'
import { claimEcologyReward } from '../ecology-rewards.js'
import timeoutPolicy from '../../configs/ecology-timeout-policy.json' with { type: 'json' }

const maps = new WeakMap()
// Only the unchanged visibility reply is independent. Expiration, random
// selection and a different map must go through the full transaction.
export function stableEcology(tables, state) {
    const ledger = state?.ecology
    if (timeoutPolicy.enabled || !Array.isArray(ledger?.visible)) return false
    const rows = maps.get(tables)?.get(state.world.map_id) ?? []
    return (
        rows.length === ledger.visible.length &&
        rows.every((row, i) => ledger.visible[i] === row.id && ledger.events?.[row.id])
    )
}
export function registerEcology(on, tables) {
    on('WorldEcologyStep', advanceEcology)
    on('WorldEcologyGetReward', claimEcologyReward)
    const configs = Map.groupBy(tables.get('world_eep'), (row) => row.worldMapID),
        templates = new Map(tables.get('world_eep_template').map((x) => [x.id, x]))
    maps.set(tables, configs)
    on('WorldEcologyReset', (c) => {
        const previous = c.state.ecology
        sweepExpiredEcology(c)
        const ecology = (c.state.ecology ??= { events: {}, visible: [] })
        let changed = previous !== ecology
        const current = configs.get(c.state.world.map_id) ?? [],
            ids = current.map((row) => row.id)
        for (const row of current)
            if (!ecology.events[row.id]) {
                changed = true
                const choices = String(row.templateList || '')
                    .split('|')
                    .filter(Boolean)
                    .map((part) => {
                        const [weight, id, ...extra] = part.split('#').map(Number)
                        ensure(
                            !extra.length && Number.isSafeInteger(weight) && weight > 0 && templates.has(id),
                            'Invalid ecology template configuration',
                            ErrorCode.WorldInvalidEcologyConfig,
                        )
                        return { weight, id }
                    })
                const total = choices.reduce((n, x) => n + x.weight, 0)
                ensure(
                    total > 0 && total <= 0x7fffffff,
                    'Invalid ecology template weights',
                    ErrorCode.WorldInvalidEcologyConfig,
                )
                let draw = c.randomInt(total),
                    selected
                for (const choice of choices) {
                    draw -= choice.weight
                    if (draw < 0) {
                        selected = choice.id
                        break
                    }
                }
                ecology.events[row.id] = {
                    id: row.id,
                    template_id: selected,
                    step: 0,
                    status: 0,
                    timestamp: c.now,
                    triggertimes: 0,
                }
            }
        const removed = ecology.visible.filter((id) => !ids.includes(id))
        changed ||= ecology.visible.length !== ids.length || ecology.visible.some((id, i) => id !== ids[i])
        ecology.visible = ids
        // This is local snapshot metadata, not a client polling clock. Retain
        // it on identical refreshes so Store can skip an unchanged profile.
        if (changed) ecology.refreshed_at = c.now
        c.pushBefore('CSProtoWorldEcologySync', {
            event_data: ids.map((id) => ecology.events[id]),
            del_event: removed,
            group_data: [],
            del_group: [],
        })
        return {}
    })
}
