import policy from '../configs/metsa-pickup-policy.json' with { type: 'json' }
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { nativeBuffCounter, nativeBuffReceiptCounter } from './native-buff-identity.js'
import { currentBulletSourceScope } from './bullet-source-scope.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroPublishedSkills } from './battle.js'
import { arenaElementMetadata } from './npc-kibo-elements.js'

const caches = new WeakMap(),
    warned = new Set(),
    entries = Array.isArray(policy.entries) ? policy.entries : [],
    candidates = new Set(entries.map((row) => row?.elementId))
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[metsa-pickup] ' + JSON.stringify({ reason, action: 'preserve-effect-skip-unproven-statistic' }))
    } catch {}
}
function fields(value) {
    const result = new Map()
    for (const part of String(value ?? '').split('|')) {
        const at = part.indexOf('#')
        if (at <= 0 || result.has(part.slice(0, at))) return null
        result.set(part.slice(0, at), part.slice(at + 1))
    }
    return result
}
function binding(tables) {
    if (caches.has(tables)) return caches.get(tables)
    let result = null
    try {
        if (
            policy.version !== 1 ||
            policy.origin !== 'LOCAL' ||
            policy.enabled !== true ||
            policy.officiallyVerified !== false ||
            policy.condition !== 16064 ||
            policy.heroId !== 107002 ||
            policy.conditionName !== 'MetsaSkill' ||
            policy.source !== 'native-seed-contact-marker-add' ||
            policy.actors !== 'active-formation-metsa-source-and-hero-receiver' ||
            policy.amount !== 'one-per-new-contact-marker-instance' ||
            policy.history !== 'new-accepted-adds-only' ||
            tables.find('common_condition', 16064)?.name !== 'MetsaSkill' ||
            tables.find('common_condition', 16064)?.type !== 0 ||
            tables.find('hero', 107002)?.isUsable !== 1 ||
            entries.length !== 2
        )
            throw Error('source model')
        const byElement = new Map(),
            items = new Set()
        for (const row of entries) {
            const item = tables.find('battlefield_item', row.itemId),
                numbers = fields(item?.param),
                strings = fields(item?.stringParam),
                metadata = arenaElementMetadata(row.elementId)
            if (
                !Number.isSafeInteger(row.itemId) ||
                row.itemId <= 0 ||
                !Number.isSafeInteger(row.elementId) ||
                row.elementId <= 0 ||
                items.has(row.itemId) ||
                byElement.has(row.elementId) ||
                item?.itemType !== 2 ||
                item.skillList !== '' ||
                numbers?.get('DieWithInject') !== '1' ||
                numbers?.get('TargetType') !== '2' ||
                strings?.get('EntityType') !== '1' ||
                strings
                    ?.get('InjectElements')
                    ?.split('_')
                    .filter((id) => Number(id) === row.elementId).length !== 1 ||
                metadata.status !== 'resolved' ||
                metadata.type !== 'ConfigTBuffElementParams' ||
                metadata.snapshot !== false
            )
                throw Error('contact source')
            items.add(row.itemId)
            byElement.set(row.elementId, row.itemId)
        }
        result = byElement
    } catch {
        diagnose('current-contact-source-unavailable')
    }
    caches.set(tables, result)
    return result
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16064,
    heroId: 107002,
    stateKey: 'metsaPickupProgress',
    diagnose,
})
export const metsaPickupRule = progress.rule
export const metsaPickupValue = progress.value
export const metsaPickupCandidate = (e) => e.op === 1 && candidates.has(e.buff?.cfg_id)

export function metsaPickupObserver(c) {
    let initialized = false,
        sources,
        connection,
        last = null,
        heroes,
        published,
        amount = 0n
    function initialize() {
        if (initialized) return last !== null
        initialized = true
        if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return false
        sources = binding(c.tables)
        if (!sources || progress.value(c.tables, c.state, [16064, 1]) === null) return false
        connection = currentBulletSourceScope(c).connection
        last = nativeBuffReceiptCounter(c.state.metsaPickupProgress?.nativeReceipt, connection)
        if (last === null) {
            diagnose('invalid-committed-native-receipt')
            return false
        }
        const manager = activeFormationManager(c.state),
            group = manager?.groups.find((g) => g.id === manager.cur_group),
            ids = new Set(group?.heros.map((row) => row.hero_id) ?? [])
        heroes = new Map()
        for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
            if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero)
        published = new Map()
        return true
    }
    function element(e, previous) {
        if (!metsaPickupCandidate(e) || previous) return
        try {
            if (!initialize()) return
            const itemId = sources.get(e.buff.cfg_id),
                b = e.buff,
                verify = e.verify_info,
                owner = heroes.get(b.attacker_id),
                receiver = heroes.get(e.tar_id),
                time = String(verify?.op_time ?? '0'),
                barrier = c.state.combat?.runtimeActivatedAtMs ?? '0'
            if (
                !itemId ||
                owner?.conf_id !== policy.heroId ||
                !receiver ||
                b.executor_id !== e.tar_id ||
                b.source_id !== owner.guid ||
                b.creator_id !== owner.guid ||
                (b.from_type ?? 0) !== 0 ||
                String(b.source_behavior_id ?? '0') !== String(itemId) ||
                verify?.source_type !== 1 ||
                String(verify.source_id) !== String(itemId) ||
                String(verify.related_index ?? '0') !== '0' ||
                String(e.parentUniqueId ?? '0') !== '0' ||
                !/^[1-9]\d{0,19}$/.test(time) ||
                BigInt(time) > 0xffffffffffffffffn ||
                BigInt(time) < BigInt(barrier)
            ) {
                diagnose('unproven-current-contact-signature')
                return
            }
            if (!published.has(owner.guid))
                published.set(
                    owner.guid,
                    new Set(heroPublishedSkills(c.tables, c.state, owner).map((row) => row.skill_id)),
                )
            if (!published.get(owner.guid).has(b.from_params)) return
            const counter = nativeBuffCounter(e.uniqueId, c.id)
            if (counter === null) {
                diagnose('unsupported-native-element-identity')
                return
            }
            if (counter <= last) {
                if (counter < last) diagnose('late-or-recycled-native-counter')
                return
            }
            last = counter
            amount++
        } catch {
            diagnose('current-contact-provenance-unavailable')
        }
    }
    function finish() {
        if (amount && progress.record(c, amount))
            c.state.metsaPickupProgress = {
                ...c.state.metsaPickupProgress,
                nativeReceipt: { version: 1, connection, counter: last },
            }
    }
    return { element, finish }
}
