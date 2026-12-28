import policy from '../configs/youyou-heavy-hit-policy.json' with { type: 'json' }
import sources from '../configs/youyou-heavy-hit-sources.json' with { type: 'json' }
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { arenaElementMetadata } from './npc-kibo-elements.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'
import { currentServerDamageElement } from './combat-break.js'
import { registeredWorldSummonChain } from './damage-owner.js'
import { findEffect } from './damage-journal.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroBattleConfig } from './battle.js'
import { readDraftField } from './dirty-rows.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    models = new WeakMap(),
    warned = new Set(),
    skills = new Set(sources.routes.map((row) => row.skill))
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[youyou-heavy-hit] ' + JSON.stringify({ reason, action: 'preserve-hit-skip-unproven-statistic' }))
    } catch {}
}
function binding(tables) {
    if (models.has(tables)) return models.get(tables)
    let result = null
    try {
        const hero = tables.find('hero', policy.heroId),
            marker = arenaElementMetadata(policy.markerId),
            routes = new Map()
        if (
            policy.version !== 1 ||
            policy.origin !== 'LOCAL' ||
            policy.enabled !== true ||
            policy.userApproved !== true ||
            policy.officiallyVerified !== false ||
            policy.selectedOption !== 'C' ||
            policy.condition !== 16058 ||
            policy.conditionName !== 'YouyouHitEnemyWityBuff' ||
            policy.heroId !== 101003 ||
            policy.amount !== 'each-accepted-qualified-native-hit-including-multi-target-and-multi-hit' ||
            policy.source !== 'configured-heavy-damage-or-current-registered-created-item' ||
            policy.presence !== 'current-target-positive-receiver-layers-not-incoming-combine' ||
            policy.history !== 'new-accepted-reports-only' ||
            sources.version !== 1 ||
            sources.hero !== hero?.id ||
            sources.marker !== policy.markerId ||
            hero?.isUsable !== 1 ||
            tables.find('common_condition', 16058)?.name !== policy.conditionName ||
            marker.status !== 'resolved' ||
            marker.type !== 'ConfigTBuffElementParams' ||
            marker.snapshot !== false
        )
            throw Error('current heavy model')
        for (const row of sources.routes) {
            const metadata = arenaElementMetadata(row.element),
                skill = tables.find('skill', row.skill)
            if (
                metadata.status !== 'resolved' ||
                metadata.type !== 'ConfigTDamageElementParams' ||
                skill?.parentSkill !== hero.attackSkill ||
                arenaSkillLogic(tables, row.skill)?.skillTag !== '2' ||
                !uint(row.damageType) ||
                (row.item && !tables.find('battlefield_item', row.item))
            )
                throw Error('current heavy route')
            const key = row.skill + ':' + row.element
            if (routes.has(key)) throw Error('ambiguous heavy route')
            routes.set(key, row)
        }
        if (!routes.size) throw Error('empty heavy closure')
        result = { routes }
    } catch {
        diagnose('current-heavy-source-unavailable')
    }
    models.set(tables, result)
    return result
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16058,
    heroId: 101003,
    stateKey: 'youyouHeavyHitProgress',
    diagnose,
})
export const youyouHeavyHitRule = progress.rule
export const youyouHeavyHitValue = progress.value
export const youyouHeavyHitCandidate = (hurt) => skills.has(hurt?.skill_id)
export function youyouHeavyHitObserver(c) {
    let amount = 0n,
        heroes
    const marked = new Map()
    function element(event, old) {
        if (event.buff?.cfg_id === policy.markerId || old?.buff?.cfg_id === policy.markerId)
            marked.delete(event.tar_id ?? old?.tar_id)
    }
    function hit(hurt, definition, previousHp) {
        if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return
        try {
            if (
                !Number.isInteger(hurt.dmg_inc_id) ||
                hurt.dmg_inc_id <= 0 ||
                hurt.dmg_inc_id > 0x7fffffff ||
                !Number.isInteger(hurt.hp_change) ||
                hurt.hp_change > 0 ||
                !(previousHp > 0) ||
                !definition ||
                definition.npc_duel
            )
                return
            const pack = c.tables.find('enemy_pack', definition.pack_id),
                model = binding(c.tables)
            if (
                !model ||
                !pack ||
                pack.ECampType === 2 ||
                pack.specialCreateType === 1 ||
                (pack.enemyId || pack.id) !== definition.config_id
            )
                return
            const matched = currentServerDamageElement(c, hurt),
                record = matched?.record,
                route = record && model.routes.get(hurt.skill_id + ':' + record.config_id)
            if (
                !route ||
                record.skill !== hurt.skill_id ||
                record.attacker !== hurt.from_id ||
                matched.config.damageType !== route.damageType
            )
                return
            let owner = hurt.from_id
            if (route.item) {
                const observed = [
                    ...new Set([record.source, record.attacker, record.creator].filter((id) => id && id !== '0')),
                ]
                let proof
                for (const source of observed) {
                    const chain = registeredWorldSummonChain(c, source)
                    if (
                        !chain ||
                        chain.nodes[0]?.type !== 2 ||
                        chain.nodes[0].configId !== route.item ||
                        chain.nodes.some((node) => ![1, 2, 3].includes(node.type))
                    )
                        continue
                    const allowed = new Set([chain.owner, ...chain.nodes.map((node) => node.id)])
                    if (observed.some((id) => !allowed.has(id))) continue
                    if (proof && proof.owner !== chain.owner) return
                    proof = chain
                }
                if (!proof) return
                owner = proof.owner
            } else if (record.source !== hurt.from_id) return
            if (!heroes) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((row) => row.id === manager.cur_group),
                    ids = new Set(group?.heros.map((row) => row.hero_id) ?? []),
                    roster = readDraftField(readDraftField(c.state.player, 'heros_info'), 'heros') ?? []
                heroes = new Map()
                for (const hero of [...roster, ...temporaryHeroes(c.state)])
                    if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero)
            }
            const hero = heroes.get(owner),
                layout = hero && (heroBattleConfig(c.tables, hero) ?? c.tables.find('hero', hero.conf_id))
            if (
                hero?.conf_id !== policy.heroId ||
                c.tables.find('skill', hurt.skill_id)?.parentSkill !== layout?.attackSkill
            )
                return
            if (!marked.has(hurt.tar_id))
                marked.set(
                    hurt.tar_id,
                    !!findEffect(
                        c.state.combat,
                        (row) =>
                            row?.op !== 7 &&
                            row.tar_id === hurt.tar_id &&
                            row.buff?.cfg_id === policy.markerId &&
                            uint(row.buff.layer ?? 0) &&
                            (row.buff.layer ?? 0) > 0,
                    ),
                )
            if (marked.get(hurt.tar_id)) amount++
        } catch {
            diagnose('accepted-heavy-hit-source-unavailable')
        }
    }
    return { element, hit, finish: () => amount > 0n && progress.record(c, amount) }
}
