import policy from '../configs/maple-second-stage-policy.json' with { type: 'json' }
import signatures from '../configs/maple-second-stage-signatures.json' with { type: 'json' }
import { observeArtifactSources } from './source-diagnostics.js'
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { nativeExecutionIndex, nativeExecutionReceiptCounter } from './native-execution-identity.js'
import { nativeBuffCounter } from './native-buff-identity.js'
import { currentBulletSourceScope } from './bullet-source-scope.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroPublishedSkills } from './battle.js'
import { arenaElementMetadata } from './npc-kibo-elements.js'
import { boundedSet } from './combat-state.js'

observeArtifactSources('maple-second-stage-signatures', signatures.sources)
const bindings = new WeakMap(),
    warned = new Set(),
    elementId = 199008024
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[maple-second-stage] ' + JSON.stringify({ reason, action: 'preserve-effect-skip-unproven-statistic' }),
        )
    } catch {}
}
function binding(tables) {
    if (bindings.has(tables)) return bindings.get(tables)
    let result = null
    try {
        if (
            policy.version !== 1 ||
            policy.enabled !== true ||
            policy.origin !== 'LOCAL' ||
            policy.officiallyVerified !== false ||
            policy.condition !== 16070 ||
            policy.conditionName !== 'MapleUseSkillSecond' ||
            policy.heroId !== 199008 ||
            policy.source !== 'reported-second-stage-self-marker' ||
            policy.actors !== 'active-formation-heroes-including-active-trials' ||
            policy.amount !== 'one-per-native-second-stage-entry' ||
            policy.history !== 'new-accepted-executions-only' ||
            signatures.format !== 1 ||
            signatures.heroId !== 199008 ||
            signatures.elementId !== elementId ||
            signatures.model !== policy.source ||
            !Array.isArray(signatures.direct) ||
            !signatures.direct.length ||
            tables.find('common_condition', 16070)?.name !== 'MapleUseSkillSecond' ||
            tables.find('common_condition', 16070)?.type !== 0 ||
            tables.find('hero', 199008)?.isUsable !== 1 ||
            arenaElementMetadata(elementId).type !== 'ConfigTImmuneElementParams'
        )
            throw Error('source model')
        const direct = new Map()
        for (const row of signatures.direct) {
            const key = `${row.skillId}:${row.executionOrdinal}`
            if (
                !Number.isSafeInteger(row.skillId) ||
                row.skillId <= 0 ||
                !tables.find('skill', row.skillId) ||
                !Number.isInteger(row.executionOrdinal) ||
                row.executionOrdinal < 0 ||
                row.executionOrdinal > 0xffffffff ||
                !Number.isInteger(row.behaviorId) ||
                row.behaviorId < -0x80000000 ||
                row.behaviorId > 0x7fffffff ||
                row.frame !== 0 ||
                row.target !== 0 ||
                row.combine !== 3 ||
                direct.has(key)
            )
                throw Error('signature')
            direct.set(key, String(row.behaviorId))
        }
        result = direct
    } catch {
        diagnose('current-second-stage-source-unavailable')
    }
    bindings.set(tables, result)
    return result
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16070,
    heroId: 199008,
    stateKey: 'mapleSecondStageProgress',
    diagnose,
})
export const mapleSecondStageRule = progress.rule
export const mapleSecondStageValue = progress.value
export const mapleSecondStageCandidate = (e) => e.op === 1 && e.buff?.cfg_id === elementId

export function mapleSecondStageObserver(c) {
    let initialized = false,
        valid = false,
        connection,
        last = 0,
        direct,
        heroes,
        published,
        casts,
        amount = 0n
    function initialize() {
        if (initialized) return valid
        initialized = true
        if (
            c.state.sharedTeamRun ||
            c.state.combat?.npcDuel ||
            !(direct = binding(c.tables)) ||
            progress.value(c.tables, c.state, [16070, 1]) === null
        )
            return false
        connection = currentBulletSourceScope(c).connection
        last = nativeExecutionReceiptCounter(c.state.mapleSecondStageProgress?.nativeReceipt, connection)
        if (last === null) {
            diagnose('invalid-native-execution-receipt')
            return false
        }
        const oldCasts = c.state.mapleSecondStageProgress?.castReceipts
        if (
            oldCasts !== undefined &&
            (!oldCasts ||
                typeof oldCasts !== 'object' ||
                Array.isArray(oldCasts) ||
                Object.keys(oldCasts).length > 128 ||
                !Object.entries(oldCasts).every(
                    ([id, receipt]) =>
                        /^[1-9]\d{0,19}$/.test(id) &&
                        BigInt(id) <= 0xffffffffffffffffn &&
                        nativeExecutionReceiptCounter(receipt, connection) !== null,
                ))
        ) {
            diagnose('invalid-native-cast-receipts')
            return false
        }
        casts = { ...oldCasts }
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
        if (!mapleSecondStageCandidate(e)) return
        try {
            if (!initialize()) return
            const b = e.buff,
                verify = e.verify_info,
                hero = heroes.get(e.tar_id),
                index = nativeExecutionIndex(verify?.battle_index, c.id),
                related = nativeExecutionIndex(verify?.related_index, c.id),
                time = String(verify?.op_time ?? '0')
            if (
                hero?.conf_id !== 199008 ||
                b.attacker_id !== hero.guid ||
                b.executor_id !== hero.guid ||
                b.source_id !== hero.guid ||
                b.creator_id !== hero.guid ||
                b.from_type !== 1 ||
                verify?.source_type !== 1 ||
                index === null ||
                related === null ||
                related >= index ||
                nativeBuffCounter(e.uniqueId, c.id) === null ||
                !/^[1-9]\d{0,19}$/.test(time) ||
                BigInt(time) > 0xffffffffffffffffn ||
                BigInt(time) < BigInt(c.state.combat.runtimeActivatedAtMs ?? '0') ||
                direct.get(`${b.from_params}:${b.skill_index ?? 0}`) !== String(verify.source_id)
            )
                return
            if (!published.has(hero.guid))
                published.set(
                    hero.guid,
                    new Set(heroPublishedSkills(c.tables, c.state, hero).map((row) => row.skill_id)),
                )
            if (!published.get(hero.guid).has(b.from_params)) return
            const counter = Number(index & 0xffffffffn)
            if (counter <= last) return
            const castCounter = Number(related & 0xffffffffn),
                previousCast = nativeExecutionReceiptCounter(casts[hero.guid], connection)
            if (previousCast === null || castCounter <= previousCast) return
            last = counter
            boundedSet(casts, hero.guid, { version: 1, connection, counter: castCounter }, 128)
            amount++
        } catch {
            diagnose('current-execution-provenance-unavailable')
        }
    }
    function finish() {
        const accepted = amount
        amount = 0n
        if (accepted && progress.record(c, accepted))
            c.state.mapleSecondStageProgress = {
                ...c.state.mapleSecondStageProgress,
                nativeReceipt: { version: 1, connection, counter: last },
                castReceipts: casts,
            }
    }
    return { element, finish }
}
