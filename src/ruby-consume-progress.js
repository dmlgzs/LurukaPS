import policy from '../configs/ruby-consume-policy.json' with { type: 'json' }
import signatures from '../configs/ruby-consume-signatures.json' with { type: 'json' }
import { observeArtifactSources } from './source-diagnostics.js'
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { nativeExecutionIndex, nativeExecutionReceiptCounter } from './native-execution-identity.js'
import { nativeBuffCounter } from './native-buff-identity.js'
import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroPublishedSkills } from './battle.js'
import { boundedSet } from './combat-state.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

observeArtifactSources('ruby-consume-signatures', signatures.sources)
const models = new WeakMap(),
    warned = new Set(),
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[ruby-consume] ' + JSON.stringify({ reason, action: 'preserve-effects-skip-unproven-consumption' }),
        )
    } catch {}
}
function binding(tables) {
    if (models.has(tables)) return models.get(tables)
    let model = null
    try {
        if (
            policy.version !== 1 ||
            policy.enabled !== true ||
            policy.origin !== 'LOCAL' ||
            policy.condition !== 16066 ||
            policy.heroId !== 103002 ||
            policy.sourceElement !== 103002049 ||
            policy.source !== 'ordered-consume-source-and-confirmed-layer-debit' ||
            policy.amount !== 'one-per-validated-source-with-one-observed-layer-debit' ||
            policy.history !== 'new-observed-consumption-only' ||
            String(policy.resources) !== '103002047,103002411' ||
            String(policy.displays) !== '103002087,103002412' ||
            signatures.format !== 1 ||
            signatures.heroId !== policy.heroId ||
            signatures.elementId !== policy.sourceElement ||
            signatures.model !== policy.source ||
            !Array.isArray(signatures.direct) ||
            !signatures.direct.length ||
            tables.find('common_condition', 16066)?.name !== 'RubyUseElement' ||
            tables.find('common_condition', 16066)?.type !== 0
        )
            throw Error('source model')
        const direct = new Map()
        for (const row of signatures.direct) {
            const key = `${row.skillId}:${row.executionOrdinal}`
            if (
                !tables.find('skill', row.skillId) ||
                !uint(row.executionOrdinal) ||
                !uint(row.frame) ||
                !Number.isInteger(row.behaviorId) ||
                row.behaviorId < -0x80000000 ||
                row.behaviorId > 0x7fffffff ||
                direct.has(key)
            )
                throw Error('source signature')
            direct.set(key, String(row.behaviorId))
        }
        const targets = new Set()
        for (const row of tables.get('achievement'))
            for (const leaf of finishConditionLeaves(row.finishCondition))
                if (leaf.length === 2 && leaf[0] === 16066 && uint(leaf[1]) && leaf[1] > 0) targets.add(BigInt(leaf[1]))
        model = { direct, resources: new Set(policy.resources), displays: new Set(policy.displays), targets }
    } catch {
        diagnose('current-source-model-unavailable')
    }
    models.set(tables, model)
    return model
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16066,
    heroId: 103002,
    stateKey: 'rubyConsumeProgress',
    diagnose,
})
export const rubyConsumeRule = progress.rule
export const rubyConsumeValue = progress.value

// SkillService flushes prior battle rows before a new SkillStart. No source
// from the previous execution may claim a later reload's resource snapshot.
export function clearRubyConsumeSource(c, actor, request) {
    const old = c.state.combat?.rubyConsumeRuntime
    if (old?.pending?.[actor]) {
        const next = nativeExecutionIndex(request?.verify_info?.battle_index, c.id)
        if (next !== null && Number(next & 0xffffffffn) <= old.pending[actor].counter) return
        const pending = { ...old.pending }
        delete pending[actor]
        c.state.combat.rubyConsumeRuntime = { ...old, pending }
    }
}
export function rubyConsumeObserver(c) {
    let runtime,
        model,
        scope,
        amount = 0n,
        lastCredited = 0
    const published = new Map()
    function initialize() {
        if (runtime) return true
        if (
            c.sharedBattle ||
            c.state.sharedTeamRun ||
            c.state.combat?.npcDuel ||
            !(model = binding(c.tables)) ||
            progress.value(c.tables, c.state, [16066, 1]) === null
        )
            return false
        scope = currentBulletSourceScope(c)
        const old = c.state.combat.rubyConsumeRuntime,
            receipt = nativeExecutionReceiptCounter(c.state.rubyConsumeProgress?.nativeReceipt, scope.connection)
        if (
            receipt === null ||
            (old !== undefined &&
                (!object(old) ||
                    old.version !== 1 ||
                    typeof old.connection !== 'string' ||
                    !uint(old.lastSeen) ||
                    old.lastSeen >= 0x7fffffff ||
                    !object(old.pending) ||
                    Object.keys(old.pending).length > 8))
        ) {
            diagnose('invalid-runtime-or-execution-receipt')
            return false
        }
        const sameConnection = old?.connection === scope.connection,
            sameScope = sameConnection && sameBulletSourceScope(old.scope, scope)
        runtime = {
            version: 1,
            scope,
            connection: scope.connection,
            lastSeen: Math.max(receipt, sameConnection ? old.lastSeen : 0),
            pending: sameScope ? { ...old.pending } : {},
        }
        return true
    }
    function eligible(actor) {
        const manager = activeFormationManager(c.state),
            group = manager?.groups.find((g) => g.id === manager.cur_group)
        if (group?.control !== actor || !group.heros.some((s) => s.hero_id === actor)) return null
        const hero = [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)].find((h) => h.guid === actor)
        return hero?.conf_id === 103002 ? hero : null
    }
    function source(e) {
        const b = e.buff,
            verify = e.verify_info,
            hero = eligible(e.tar_id),
            index = nativeExecutionIndex(verify?.battle_index, c.id),
            related = nativeExecutionIndex(verify?.related_index, c.id),
            time = String(verify?.op_time ?? '0')
        if (
            !hero ||
            b.attacker_id !== hero.guid ||
            b.executor_id !== hero.guid ||
            b.creator_id !== hero.guid ||
            b.source_id !== hero.guid ||
            b.from_type !== 1 ||
            verify?.source_type !== 1 ||
            index === null ||
            related === null ||
            related >= index ||
            nativeBuffCounter(e.uniqueId, c.id) === null ||
            !/^[1-9]\d{0,19}$/.test(time) ||
            BigInt(time) > 0xffffffffffffffffn ||
            BigInt(time) < BigInt(c.state.combat.runtimeActivatedAtMs ?? '0') ||
            model.direct.get(`${b.from_params}:${b.skill_index ?? 0}`) !== String(verify.source_id)
        )
            return
        if (!published.has(hero.guid))
            published.set(hero.guid, new Set(heroPublishedSkills(c.tables, c.state, hero).map((r) => r.skill_id)))
        if (!published.get(hero.guid).has(b.from_params)) return
        const counter = Number(index & 0xffffffffn)
        if (counter <= runtime.lastSeen) return true
        runtime.lastSeen = counter
        delete runtime.pending[hero.guid]
        const resources = {},
            displays = {},
            seen = new Set()
        for (const row of Object.values(c.state.combat.elements)) {
            if (row.tar_id !== hero.guid || row.buff?.creator_id !== hero.guid) continue
            const config = row.buff.cfg_id
            if (!model.resources.has(config) && !model.displays.has(config)) continue
            if (!uint(row.buff.layer ?? 0) || !row.buff.layer) continue
            if (nativeBuffCounter(row.uniqueId, c.id) === null || seen.has(config)) {
                diagnose('ambiguous-resource-snapshot')
                return true
            }
            seen.add(config)
            if (model.resources.has(config)) resources[row.uniqueId] = { config, layer: row.buff.layer }
            else displays[row.uniqueId] = true
        }
        if (!Object.keys(resources).length) return true
        boundedSet(runtime.pending, hero.guid, { sourceUid: e.uniqueId, counter, resources, displays }, 8)
        return true
    }
    function element(e, previous) {
        const marker = [1, 7].includes(e.op) && e.buff?.cfg_id === 103002049
        if (!marker && !Object.keys((runtime ?? c.state.combat.rubyConsumeRuntime)?.pending ?? {}).length) return
        try {
            if (!initialize()) return
            const old = runtime.pending[e.tar_id]
            if (marker) {
                if (!source(e)) delete runtime.pending[e.tar_id]
                return
            }
            if (!old) return
            if (
                !object(old) ||
                !object(old.resources) ||
                !object(old.displays) ||
                !uint(old.counter) ||
                !old.counter ||
                Object.keys(old.resources).length > 2 ||
                Object.keys(old.displays).length > 2
            ) {
                diagnose('invalid-pending-source')
                delete runtime.pending[e.tar_id]
                return
            }
            const resource = old.resources[e.uniqueId]
            if (
                resource &&
                e.op === 3 &&
                eligible(e.tar_id) &&
                previous?.buff?.cfg_id === resource.config &&
                previous.buff.layer === resource.layer &&
                e.buff?.layer === resource.layer - 1
            ) {
                amount++
                lastCredited = Math.max(lastCredited, old.counter)
                delete runtime.pending[e.tar_id]
                return
            }
            // Mirrored HUD resources can occur before the real pool. They do
            // not award anything and do not license unrelated actor effects.
            if (e.op === 3 && old.displays[e.uniqueId]) return
            delete runtime.pending[e.tar_id]
        } catch {
            diagnose('incomplete-consumption-evidence')
        }
    }
    function finish() {
        if (runtime) c.state.combat.rubyConsumeRuntime = runtime
        if (!amount) return false
        const before = BigInt(c.state.rubyConsumeProgress?.total ?? '0')
        if (amount && progress.record(c, amount)) {
            c.state.rubyConsumeProgress = {
                ...c.state.rubyConsumeProgress,
                nativeReceipt: { version: 1, connection: scope.connection, counter: lastCredited },
            }
            return [...model.targets].some((target) => before < target)
        }
        return false
    }
    return { element, finish }
}
