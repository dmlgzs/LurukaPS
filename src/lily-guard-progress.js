import policy from '../configs/lily-guard-policy.json' with { type: 'json' }
import signatures from '../configs/lily-guard-signatures.json' with { type: 'json' }
import { observeArtifactSources } from './source-diagnostics.js'
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { nativeExecutionIndex, nativeExecutionReceiptCounter } from './native-execution-identity.js'
import { nativeBuffCounter } from './native-buff-identity.js'
import { currentBulletSourceScope } from './bullet-source-scope.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroPublishedSkills } from './battle.js'
import { arenaElementMetadata } from './npc-kibo-elements.js'
import { boundedSet } from './combat-state.js'

observeArtifactSources('lily-guard-signatures', signatures.sources)
const caches = new WeakMap(),
    warned = new Set(),
    parents = new Set(Array.isArray(policy.parentIds) ? policy.parentIds : []),
    wills = new Set(Array.isArray(policy.willIds) ? policy.willIds : [])
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[lily-guard] ' + JSON.stringify({ reason, action: 'preserve-defense-skip-unproven-statistic' }))
    } catch {}
}
function binding(tables) {
    if (caches.has(tables)) return caches.get(tables)
    let valid = false
    try {
        valid =
            policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.enabled === true &&
            policy.officiallyVerified === false &&
            policy.condition === 16060 &&
            policy.conditionName === 'LilyUseSkill' &&
            policy.heroId === 102001 &&
            policy.markerId === 62 &&
            JSON.stringify(policy.parentIds) === '[102001110,102001420]' &&
            JSON.stringify(policy.willIds) === '[102001421,102001424]' &&
            policy.source === 'native-will-trigger-success-marker-add' &&
            policy.actors === 'active-lily-owner-and-active-hero-recipient' &&
            policy.amount === 'one-per-native-automatic-guard-execution' &&
            policy.history === 'new-accepted-executions-only' &&
            tables.find('common_condition', 16060)?.name === 'LilyUseSkill' &&
            tables.find('common_condition', 16060)?.type === 0 &&
            tables.find('hero', 102001)?.isUsable === 1 &&
            arenaElementMetadata(62).type === 'ConfigTBuffElementParams' &&
            signatures.format === 1 &&
            signatures.model === 'qualified-will-trigger-chain' &&
            JSON.stringify(signatures.willIds) === JSON.stringify(policy.willIds) &&
            Array.isArray(signatures.parents) &&
            signatures.parents.length === parents.size &&
            new Set(signatures.parents.map((row) => row.id)).size === parents.size &&
            signatures.parents.every(
                (row) =>
                    parents.has(row.id) &&
                    row.type === 'ConfigTTriggerElementParams' &&
                    row.snapshot === false &&
                    row.event === 3 &&
                    row.once === 1 &&
                    row.markerId === 62 &&
                    row.assetPath === `Assets/ResourcesAssets/Config/Battle/Element/Assets/ast_${row.id}.asset`,
            )
    } catch {}
    if (!valid) diagnose('current-will-source-unavailable')
    caches.set(tables, valid)
    return valid
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16060,
    heroId: 102001,
    stateKey: 'lilyGuardProgress',
    diagnose,
})
export const lilyGuardRule = progress.rule
export const lilyGuardValue = progress.value
export const lilyGuardCandidate = (e) =>
    ((e.op === 1 || e.op === 7) && (parents.has(e.buff?.cfg_id) || wills.has(e.buff?.cfg_id))) ||
    (e.op === 1 && e.buff?.cfg_id === policy.markerId)

export function lilyGuardObserver(c) {
    let initialized = false,
        valid = false,
        connection,
        last,
        heroes,
        published,
        receipts,
        amount = 0n
    function initialize() {
        if (initialized) return valid
        initialized = true
        if (
            c.state.sharedTeamRun ||
            c.state.combat?.npcDuel ||
            !binding(c.tables) ||
            progress.value(c.tables, c.state, [16060, 1]) === null
        )
            return false
        connection = currentBulletSourceScope(c).connection
        last = nativeExecutionReceiptCounter(c.state.lilyGuardProgress?.nativeReceipt, connection)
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
        valid = true
        return true
    }
    function element(e) {
        if (!lilyGuardCandidate(e)) return
        try {
            if (!initialize()) return
            const b = e.buff,
                verify = e.verify_info,
                owner = heroes.get(b.attacker_id),
                receiver = heroes.get(e.tar_id),
                index = nativeExecutionIndex(verify?.battle_index, c.id),
                time = String(verify?.op_time ?? '0')
            if (
                owner?.conf_id !== policy.heroId ||
                !receiver ||
                b.executor_id !== e.tar_id ||
                b.source_id !== owner.guid ||
                b.creator_id !== owner.guid ||
                index === null ||
                nativeBuffCounter(e.uniqueId, c.id) === null ||
                !/^[1-9]\d{0,19}$/.test(time) ||
                BigInt(time) > 0xffffffffffffffffn ||
                BigInt(time) < BigInt(c.state.combat.runtimeActivatedAtMs ?? '0')
            )
                return
            if (!published.has(owner.guid))
                published.set(
                    owner.guid,
                    new Set(heroPublishedSkills(c.tables, c.state, owner).map((row) => row.skill_id)),
                )
            if (!published.get(owner.guid).has(b.from_params)) return
            if (parents.has(b.cfg_id) || wills.has(b.cfg_id)) {
                if (!receipts) {
                    const saved = c.state.combat.lilyGuardParents
                    if (
                        saved !== undefined &&
                        (!saved ||
                            typeof saved !== 'object' ||
                            Array.isArray(saved) ||
                            Object.keys(saved).length > 128 ||
                            !Object.values(saved).every(
                                (row) =>
                                    row &&
                                    typeof row.connection === 'string' &&
                                    /^[a-f0-9]{64}$/.test(row.connection) &&
                                    nativeExecutionIndex(row.index, c.id) !== null &&
                                    (parents.has(row.config) || wills.has(row.config)),
                            ))
                    ) {
                        diagnose('invalid-current-parent-receipts')
                        return
                    }
                    receipts = { ...saved }
                }
                if (parents.has(b.cfg_id)) {
                    const will = c.state.combat.elements[e.parentUniqueId],
                        proof = receipts[e.parentUniqueId],
                        willIndex = nativeExecutionIndex(proof?.index, c.id)
                    if (
                        !wills.has(will?.buff?.cfg_id) ||
                        proof?.connection !== connection ||
                        proof.owner !== owner.guid ||
                        proof.target !== e.tar_id ||
                        proof.skill !== b.from_params ||
                        proof.config !== will.buff.cfg_id ||
                        willIndex === null ||
                        willIndex >= index ||
                        will.verify_info?.battle_index !== proof.index ||
                        verify.source_type !== 2 ||
                        verify.related_index !== proof.index
                    ) {
                        diagnose('unproven-qualified-will-parent')
                        return
                    }
                }
                boundedSet(
                    receipts,
                    e.uniqueId,
                    {
                        connection,
                        index: verify.battle_index,
                        owner: owner.guid,
                        target: e.tar_id,
                        skill: b.from_params,
                        config: b.cfg_id,
                    },
                    128,
                )
                c.state.combat.lilyGuardParents = receipts
                return
            }
            const parent = c.state.combat.elements[e.parentUniqueId],
                receipt = c.state.combat.lilyGuardParents?.[e.parentUniqueId],
                parentIndex = nativeExecutionIndex(receipt?.index, c.id)
            if (
                !parents.has(parent?.buff?.cfg_id) ||
                parent.tar_id !== e.tar_id ||
                receipt?.connection !== connection ||
                receipt.owner !== owner.guid ||
                receipt.target !== e.tar_id ||
                receipt.skill !== b.from_params ||
                receipt.config !== parent.buff.cfg_id ||
                parentIndex === null ||
                parentIndex >= index ||
                parent.verify_info?.battle_index !== receipt.index ||
                verify?.source_type !== 2 ||
                verify.related_index !== receipt.index ||
                (b.from_type ?? 0) !== 3
            ) {
                diagnose('unproven-automatic-guard-parent')
                return
            }
            const counter = Number(index & 0xffffffffn)
            if (counter <= last) return
            last = counter
            amount++
        } catch {
            diagnose('current-automatic-guard-source-unavailable')
        }
    }
    function finish() {
        if (amount && progress.record(c, amount))
            c.state.lilyGuardProgress = {
                ...c.state.lilyGuardProgress,
                nativeReceipt: { version: 1, connection, counter: last },
            }
    }
    return { element, finish }
}
