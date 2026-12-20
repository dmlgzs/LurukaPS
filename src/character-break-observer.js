import { matchesAcceptedHurtBreakEdge } from './combat-break.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { boundedSet } from './combat-state.js'

// Consume the existing accepted edge; casts and client flags cannot create it.
// Character adapters own their source predicate and persistent ledger identity.
export function characterBreakObserver(c, { binding, progress, diagnose, heroId, receiptField, accept }) {
    let amount = 0n,
        receipts,
        heroes
    function edge(value) {
        if (!value || c.state.sharedTeamRun || c.state.combat?.npcDuel) return
        try {
            if (!binding(c.tables) || !matchesAcceptedHurtBreakEdge(c, value)) return
            const hurt = value.hurt,
                definition = c.state.combat.entities[value.id],
                pack = c.tables.find('enemy_pack', definition?.pack_id)
            if (
                !pack ||
                pack.ECampType === 2 ||
                pack.specialCreateType === 1 ||
                (pack.enemyId || pack.id) !== definition.config_id ||
                !Number.isSafeInteger(hurt.skill_id) ||
                hurt.skill_id <= 0
            )
                return
            if (!heroes) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((g) => g.id === manager.cur_group),
                    ids = new Set(group?.heros.map((row) => row.hero_id) ?? [])
                heroes = new Map()
                for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
                    if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero)
            }
            const hero = heroes.get(hurt.from_id)
            if (hero?.conf_id !== heroId || !accept(value, hero)) return
            if (!receipts) {
                const saved = c.state.combat[receiptField]
                if (
                    saved !== undefined &&
                    (!saved ||
                        typeof saved !== 'object' ||
                        Array.isArray(saved) ||
                        Object.keys(saved).length > 512 ||
                        !Object.values(saved).every((v) => typeof v === 'string' && v.length <= 160))
                ) {
                    diagnose('invalid-current-receipts')
                    return
                }
                receipts = { ...saved }
            }
            const key = `${c.state.combat.runtimeEpoch}:${value.next.generation}:${value.next.start_ms}`
            if (receipts[value.id] === key) return
            boundedSet(receipts, value.id, key, 512)
            amount++
        } catch {
            diagnose('current-break-attribution-unavailable')
        }
    }
    function finish() {
        if (amount && progress.record(c, amount)) c.state.combat[receiptField] = receipts
    }
    return { edge, finish }
}
