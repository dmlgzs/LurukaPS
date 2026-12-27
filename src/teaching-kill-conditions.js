import fs from 'node:fs'
import { temporaryHeroes, activeFormationManager } from './trial-actors.js'
import policy from '../configs/teaching-vm-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import {
    currentTeachingShape,
    observeCurrentTeachingProof,
    currentTeachingProofReady,
    currentTeachingIntentReady,
    currentTeachingReceipt,
} from './current-teaching-proof.js'
import { observeArtifactSource } from './source-diagnostics.js'
import currentKills from '../configs/battle-config/story-kill-rules.json' with { type: 'json' }
import { trialPetHydrationDefinition } from './trial-pet-hydration.js'
import { currentSceneTrialRoster } from './current-scene-trials.js'
function currentData(filename) {
    const file = new URL('../configs/battle-config/' + filename, import.meta.url)
    if (!fs.existsSync(file)) return null
    let value
    try {
        value = JSON.parse(fs.readFileSync(file))
    } catch {
        ensure(false, 'Current teaching data file is malformed: ' + filename, ErrorCode.GameConfig)
    }
    ensure(
        value && value.schemaVersion === 1 && observeArtifactSource('teaching-kill-conditions.js:value', () => value),
        'Current teaching data version is malformed: ' + filename,
        ErrorCode.GameConfig,
    )
    return value
}
const currentCatalogue = currentData('teaching-current-proof-ir.json')
const currentDamage = currentData('teaching-current-damage-predicate.json')
ensure(
    !currentCatalogue ||
        (currentCatalogue.kind === 'current-teaching-proof-ir' &&
            currentCatalogue.clockPolicy?.id === policy.id &&
            Array.isArray(currentCatalogue.profiles) &&
            currentCatalogue.profiles.length > 0 &&
            currentCatalogue.profiles.every(
                (r) =>
                    r &&
                    Number.isSafeInteger(r.battleFsmType) &&
                    r.battleFsmType > 0 &&
                    r.sourceShape === currentTeachingShape &&
                    /^[0-9a-f]{64}$/.test(r.sourceSha256) &&
                    Array.isArray(r.ops) &&
                    r.ops.length > 0,
            ) &&
            new Set(currentCatalogue.profiles.map((r) => r.battleFsmType)).size === currentCatalogue.profiles.length),
    'Current teaching profile catalogue is malformed',
    ErrorCode.GameConfig,
)
ensure(
    !currentDamage ||
        (currentDamage.sourceType === 'Azur.Core.MMap.ConfigTDamageElementParams' &&
            currentDamage.elements &&
            typeof currentDamage.elements === 'object' &&
            !Array.isArray(currentDamage.elements)),
    'Current teaching damage catalogue is malformed',
    ErrorCode.GameConfig,
)
const currentRules = new Map(
    (currentCatalogue?.profiles ?? []).map((rule) => [
        rule.battleFsmType,
        { ...rule, damageElements: currentDamage?.elements },
    ]),
)
// Current authored terminal actions identify which teaching rooms require a
// client-condition proof. The old handpicked legacy rule set is not complete.
ensure(
    currentKills?.schemaVersion === 1 &&
        currentKills.origin === 'CURRENT_CLIENT_STATIC' &&
        Array.isArray(currentKills.profiles) &&
        currentKills.profiles.every(
            (profile) =>
                profile &&
                Number.isSafeInteger(profile.battleFsmType) &&
                profile.battleFsmType > 0 &&
                Array.isArray(profile.rules) &&
                profile.rules.every((rule) => rule && ['story', 'client-condition'].includes(rule.validation)),
        ),
    'Current teaching terminal catalogue is malformed',
    ErrorCode.GameConfig,
)
const currentScriptedConditions = new Map(
    currentKills.profiles
        .filter(
            (profile) =>
                profile.rules.some((rule) => rule.validation === 'client-condition') &&
                !profile.rules.some((rule) => rule.validation === 'story'),
        )
        .map((profile) => [profile.battleFsmType, profile]),
)
export function currentTeachingProofCapability(battleFsmType) {
    const rule = currentRules.get(battleFsmType)
    if (
        rule?.requiredItemSkills?.some(
            (id) =>
                !rule.ops
                    .flatMap((op) => (['any-of', 'all-of', 'branch-sum'].includes(op.kind) ? op.children : [op]))
                    .some((op) => op.id === id && op.skillProducer),
        )
    )
        return { available: false, reason: 'current-teaching-item-skill-producer-unavailable' }
    if (rule?.ops?.some((op) => op.kind === 'attack-hit') && !currentDamage)
        return { available: false, reason: 'current-teaching-damage-predicate-unavailable' }
    if (
        (rule?.producerContractsRequired || rule?.ops?.some((op) => op?.kind === 'skill' || op?.kind === 'any-of')) &&
        rule.ops.some((op) => op?.kind === 'element' && (!op.elementContract || !op.networkOperations))
    )
        return { available: false, reason: 'current-teaching-element-contract-unavailable' }
    return rule
        ? { available: true, source: rule.sourceSha256 }
        : { available: false, reason: 'current-teaching-proof-ir-unavailable' }
}
const rules = new Map(
    JSON.parse(
        fs.readFileSync(new URL('../configs/battle-config/teaching-kill-conditions.json', import.meta.url)),
    ).rules.map((r) => [r.battleFsmType, r]),
)
function assertCurrentProducerBindings(tables, rule, sceneId) {
    for (const op of rule.ops.flatMap((op) =>
        ['any-of', 'all-of', 'branch-sum'].includes(op.kind) ? op.children : [op],
    )) {
        const binding = op.skillProducer?.sourceBinding ?? op.elementContract?.sourceBinding
        if (!binding) continue
        ensure(
            binding && typeof binding === 'object',
            'Current teaching producer binding is malformed',
            ErrorCode.GameConfig,
        )
        if (binding.kind === 'trial-pet-skill') {
            ensure(
                [binding.customizedId, binding.petId, binding.skillId, binding.slot].every(
                    (id) => Number.isSafeInteger(id) && id > 0,
                ) && binding.directTarget === 1,
                'Current teaching trial pet binding is malformed',
                ErrorCode.GameConfig,
            )
            const data = trialPetHydrationDefinition(tables, binding.customizedId)
            ensure(
                data.custom.petId === binding.petId &&
                    data.skills.some(
                        (skill) => skill.skill_id === binding.skillId && skill.skill_slot === binding.slot,
                    ) &&
                    currentSceneTrialRoster(tables, sceneId)?.pets.some((pet) => pet.id === binding.customizedId),
                'Current teaching trial pet skill producer is unavailable',
                ErrorCode.FunctionClosed,
            )
            continue
        }
        ensure(
            binding.kind === 'battlefield-item-skill',
            'Current teaching producer binding is not implemented',
            ErrorCode.FunctionClosed,
        )
        ensure(
            [binding.itemId, binding.skillId, binding.slot].every((id) => Number.isSafeInteger(id) && id > 0),
            'Current teaching item identity is malformed',
            ErrorCode.GameConfig,
        )
        const item = tables.find('battlefield_item', binding.itemId)
        ensure(item, 'Current teaching item configuration is unavailable', ErrorCode.GameConfig)
        ensure(
            [1, 11].includes(binding.itemType ?? 1) && item.itemType === (binding.itemType ?? 1),
            'Current teaching item model is not implemented',
            ErrorCode.FunctionClosed,
        )
        ensure(
            typeof item.skillList === 'string' && /^\d+#\d+(?:\|\d+#\d+)*$/.test(item.skillList),
            'Current teaching item skill list is malformed',
            ErrorCode.GameConfig,
        )
        const entries = item.skillList
            .split('|')
            .map((pair) => pair.split('#').map(Number))
            .filter(([slot]) => slot === binding.slot)
        ensure(
            entries.length === 1 && entries[0][1] === binding.skillId,
            'Current teaching item skill binding changed',
            ErrorCode.FunctionClosed,
        )
    }
}
function selectedCurrentRule(tables, group, sceneId) {
    if (group?.canForceKill !== 1) return null
    const rule = currentRules.get(group.battleFsmType)
    ensure(
        !rules.has(group.battleFsmType) || rule,
        'Current teaching proof capability is unavailable',
        ErrorCode.FunctionClosed,
    )
    if (rule) {
        ensure(
            currentTeachingProofCapability(group.battleFsmType).available,
            'Current teaching proof producer capability is unavailable',
            ErrorCode.FunctionClosed,
        )
        assertCurrentProducerBindings(tables, rule, sceneId)
    }
    return rule
}
export function assertCurrentTeachingProofCapabilities(tables, config) {
    for (const { scene } of config.scenes) {
        const [kind, spawner, , target] = String(scene.victoryCondition).split('#').map(Number)
        if (kind !== 2500) continue
        for (const row of tables.get('worldmap_' + scene.id))
            if (row.spawnerId === spawner && (!target || row.id === target)) {
                const group = tables.find('world_enemy_group', row.expandId),
                    required = group?.canForceKill === 1 && currentScriptedConditions.get(group.battleFsmType)
                if (required) {
                    const capability = currentTeachingProofCapability(group.battleFsmType)
                    ensure(
                        capability.available,
                        'Current teaching condition proof is not implemented',
                        ErrorCode.FunctionClosed,
                    )
                    ensure(
                        capability.source === required.sourceGraphSha256,
                        'Current teaching proof differs from its authored terminal graph',
                        ErrorCode.GameConfig,
                    )
                }
                const rule = selectedCurrentRule(tables, group, scene.id)
                if (config.routeModel === 'local-scripted-course') {
                    const goals = String(scene.stringParam)
                        .split('|')
                        .find((s) => s.startsWith('battle_challenge#'))
                        ?.split('#')[1]
                    const ids = goals?.split(';').map((s) => Number(s.split(':')[0]))
                    const triggers = rule?.ops.filter((op) => op.kind !== 'wait')
                    ensure(
                        ids?.length > 0 &&
                            triggers?.length === ids.length &&
                            triggers.every((op, i) => op.stage === i && op.challengeId === ids[i]),
                        'Teaching course challenge sequence changed',
                        ErrorCode.GameConfig,
                    )
                }
            }
    }
}
// Cache only the static selectors. Group eligibility, actor bindings, and
// progress still come from the current event and its active instance.
const courseTasks = new WeakMap(),
    sceneTargets = new WeakMap()
function targets(tables, state) {
    const run = state.storyCampaign
    if (
        !run?.teaching_id ||
        !validInstance(run.instance_id) ||
        run.status !== 2 ||
        run.map_id !== state.world.map_id ||
        state.combat?.map_id !== run.map_id
    )
        return []
    const tasks = tables.get('train_task')
    let byId = courseTasks.get(tasks)
    if (!byId) {
        byId = new Map(tasks.map((t) => [t.taskid, t]))
        courseTasks.set(tasks, byId)
    }
    if (byId.get(run.teaching_id)?.dungeonId !== run.dungeon_id || !run.scenes.includes(run.map_id)) return []
    const condition = tables.find('dungeon_scene', run.map_id)?.victoryCondition
    if (!condition) return []
    const rows = tables.get('worldmap_' + run.map_id)
    let selection = sceneTargets.get(rows)
    if (!selection || selection.condition !== condition) {
        const [kind, spawner, , target] = String(condition).split('#').map(Number)
        if (kind !== 2500) return []
        selection = {
            condition,
            rows: rows.filter((row) => row.spawnerId === spawner && (!target || row.id === target)),
        }
        sceneTargets.set(rows, selection)
    }
    const result = []
    for (const row of selection.rows) {
        const group = tables.find('world_enemy_group', row.expandId)
        const rule = selectedCurrentRule(tables, group, run.map_id)
        if (rule) result.push({ row, group, rule })
    }
    return result
}
function validProof(state, row, rule) {
    const p = state.combat?.teachingProof?.[row.id],
        run = state.storyCampaign
    return p &&
        run &&
        validInstance(run.instance_id) &&
        p.instance === run.instance_id &&
        p.map === run.map_id &&
        p.source === rule.sourceSha256
        ? p
        : null
}
function validInstance(id) {
    return Number.isSafeInteger(id) && id > 0
}
function activeTrialActor(state, actor) {
    const manager = activeFormationManager(state),
        formation = manager?.groups.find((g) => g.id === manager.cur_group)
    return temporaryHeroes(state).some((h) => h.guid === actor) && formation?.heros.some((h) => h.hero_id === actor)
}
function timedProof(state, row, rule) {
    const p = validProof(state, row, rule)
    if (
        p?.version !== 2 ||
        p.policy !== policy.id ||
        rule.proofPolicy !== policy.id ||
        !Number.isSafeInteger(p.op) ||
        p.op < 0 ||
        p.op > rule.ops.length ||
        !Number.isSafeInteger(p.last_event_ms) ||
        !Number.isSafeInteger(p.not_before_ms) ||
        p.last_event_ms < 0 ||
        p.not_before_ms < p.last_event_ms ||
        !Array.isArray(p.receipts) ||
        p.receipts.length > policy.maxReceipts ||
        p.receipts.some((r) => typeof r !== 'string') ||
        !activeTrialActor(state, p.actor)
    )
        return null
    return p
}
function validTime(ms) {
    return Number.isSafeInteger(ms) && ms >= 0
}
export function teachingKillReady(tables, state, objectId, now, nowMs) {
    const target = targets(tables, state).find((t) => t.row.id === objectId)
    if (!target) return null
    if (target.rule.sourceShape === currentTeachingShape)
        return currentTeachingProofReady(state, target.row, target.rule, nowMs) ? target : null
    if (target.rule.ops) {
        const proof = timedProof(state, target.row, target.rule)
        return proof &&
            !proof.blocked &&
            proof.op === target.rule.ops.length &&
            validTime(nowMs) &&
            nowMs >= proof.not_before_ms &&
            nowMs >= proof.last_event_ms
            ? target
            : null
    }
    const proof = validProof(state, target.row, target.rule),
        delay = target.rule.completionDelaySeconds ?? 0
    return proof?.step === target.rule.steps.length &&
        (!delay ||
            (Number.isSafeInteger(proof.completed_at) &&
                Number.isSafeInteger(now) &&
                now >= proof.completed_at + delay))
        ? target
        : null
}
export function teachingSceneKillReady(tables, state, now, nowMs) {
    const run = state.storyCampaign
    if (!run?.teaching_id) return false
    const rows = tables
        .get('worldmap_' + run.map_id)
        .filter(
            (row) =>
                tables.find('world_spawner', row.spawnerId)?.objectType === 50 &&
                state.worldObjects?.[run.map_id + ':' + row.id]?.active !== false,
        )
    return (
        rows.length > 0 &&
        rows.every((row) => {
            const packs = String(tables.find('world_enemy_group', row.expandId)?.enemyList ?? '')
                .split('|')
                .filter(Boolean)
            return (
                packs.length > 0 &&
                (packs.every((pack, slot) => {
                    const e = state.combat?.entities[((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString()]
                    return e?.hp === 0 && e.alive_state === 1 && !e.captured && e.pack_id === Number(pack)
                }) ||
                    !!teachingKillReady(tables, state, row.id, now, nowMs) ||
                    targets(tables, state).some(
                        (target) =>
                            target.row.id === row.id &&
                            target.rule.sourceShape === currentTeachingShape &&
                            currentTeachingIntentReady(state, target.row, target.rule),
                    ))
            )
        })
    )
}
function observe(c, actor, event, key) {
    const list = targets(c.tables, c.state)
    if (!list.length) return
    for (const { row, rule } of list) {
        if (c.state.worldObjects?.[c.state.world.map_id + ':' + row.id]?.active === false) continue
        if (rule.sourceShape === currentTeachingShape) {
            const receipt = currentTeachingReceipt(rule, actor, event)
            observeCurrentTeachingProof(c, actor, event, receipt, row, rule)
            continue
        }
        if (!activeTrialActor(c.state, actor)) continue
        if (rule.ops) {
            // Only the legacy timed proof consumes this flag. For an element
            // the observed actor is its executor, checked immediately above.
            observeTimedTeachingProof(
                c,
                actor,
                event.kind === 'element' ? { ...event, heroExecutor: true } : event,
                key,
                row,
                rule,
            )
            continue
        }
        if (event.recordOnly) continue
        const prior = validProof(c.state, row, rule),
            step = prior?.step ?? 0,
            wanted = rule.steps[step]
        if (
            !wanted ||
            wanted.kind !== event.kind ||
            wanted.id !== event.id ||
            (wanted.kind === 'skill' && wanted.index !== event.index)
        )
            continue
        if (prior?.receipts.includes(key)) continue
        // Copy only this bounded proof. SkillStart remains on the deferred memory
        // path; encoding failures cannot leak progress into the borrowed base state.
        c.state.combat.teachingProof = {
            ...c.state.combat.teachingProof,
            [row.id]: {
                instance: c.state.storyCampaign.instance_id,
                map: c.state.world.map_id,
                source: rule.sourceSha256,
                step: step + 1,
                receipts: [...(prior?.receipts ?? []), key],
                ...(rule.completionDelaySeconds && step + 1 === rule.steps.length ? { completed_at: c.now } : {}),
            },
        }
    }
}
export function observeTimedTeachingProof(c, actor, event, key, row, rule) {
    const ms = c.arena_now_ms
    if (
        !validInstance(c.state.storyCampaign?.instance_id) ||
        !validTime(ms) ||
        rule.proofPolicy !== policy.id ||
        !activeTrialActor(c.state, actor)
    )
        return
    const prior = timedProof(c.state, row, rule)
    if (prior?.blocked || (prior && (prior.actor !== actor || ms < prior.last_event_ms))) return
    const op = prior?.op ?? 0,
        wanted = rule.ops[op],
        matches = (candidate) =>
            candidate &&
            candidate.kind === event.kind &&
            candidate.id === event.id &&
            (candidate.kind !== 'skill' || candidate.index === event.index) &&
            (candidate.kind !== 'element' ||
                (JSON.stringify(candidate.executorTypes) === '[1]' &&
                    event.heroExecutor &&
                    (candidate.networkOperation === event.operation ||
                        (event.retired && candidate.networkOperation === 1))))
    if (!wanted || !rule.ops.some(matches)) return
    if (prior?.receipts.includes(key)) return
    // Only this bounded proof is replaced. No timers, SQL or full-state clone are
    // introduced on the high-frequency skill/element observation paths.
    const receipts = [...(prior?.receipts ?? []), key]
    if (receipts.length > policy.maxReceipts) {
        c.state.combat.teachingProof = {
            ...c.state.combat.teachingProof,
            [row.id]: { ...prior, blocked: true, blocked_reason: 'receipt-capacity-exceeded' },
        }
        return
    }
    const early =
        event.recordOnly ||
        (event.kind === 'element' && !event.fresh) ||
        !matches(wanted) ||
        (prior && ms < prior.not_before_ms)
    let next = op,
        deadline = prior?.not_before_ms ?? ms
    if (!early) {
        next++
        deadline = ms
        while (rule.ops[next]?.kind === 'wait') {
            deadline += rule.ops[next].milliseconds
            next++
        }
    }
    c.state.combat.teachingProof = {
        ...c.state.combat.teachingProof,
        [row.id]: {
            version: 2,
            policy: policy.id,
            actor,
            instance: c.state.storyCampaign.instance_id,
            map: c.state.world.map_id,
            source: rule.sourceSha256,
            op: next,
            receipts,
            last_event_ms: early && prior ? prior.last_event_ms : ms,
            not_before_ms: deadline,
        },
    }
}
export function observeTeachingSkill(c, id, r) {
    if (!c.state.storyCampaign?.teaching_id) return
    const cast = String(r.skill?.begin_time ?? r.op_time ?? '0')
    // A cast timestamp is required for retry-safe counting. Do not use frame
    // sequence numbers: a client resend may arrive under a different sequence.
    if (cast === '0') return
    observe(
        c,
        id,
        {
            kind: 'skill',
            id: r.skill.skill_id,
            index: r.skill.index ?? 0,
            slot: r.skill.slot,
            cast,
            stamp: r.op_time,
            unitId: String(r.unit_id ?? '0'),
            verificationIndex: String(r.verify_info?.battle_index ?? '0'),
            sourceType: r.verify_info?.source_type ?? 0,
        },
        `s:${id}:${r.skill.skill_id}:${r.skill.index ?? 0}:${cast}`,
    )
}
export function observeTeachingElement(c, e, previous) {
    // Same condition as targets(); most battles are not lessons.
    if (!c.state.storyCampaign?.teaching_id) return
    if (e.op === 2 && previous?.buff?.cfg_id && e.uniqueId !== '0') {
        const executor = previous.buff.executor_id
        observe(
            c,
            executor,
            {
                kind: 'element',
                id: previous.buff.cfg_id,
                operation: 2,
                retired: true,
                recordOnly: true,
                fresh: false,
                element: { ...e, buff: previous.buff },
            },
            `e:${executor}:${e.uniqueId}`,
        )
        return
    }
    if (![1, 7, 10].includes(e.op) || !e.buff?.cfg_id || e.uniqueId === '0') return
    // Current WaitElementAdd.OnElementInjected checks IElement.executor's entity
    // type, not the entity receiving the element. Enemy-targeted effects from
    // the active trial hero must count; enemy-applied effects must not.
    const executor = e.buff.executor_id
    observe(
        c,
        executor,
        {
            kind: 'element',
            id: e.buff.cfg_id,
            operation: e.op,
            fresh: !previous,
            element: e,
        },
        `e:${executor}:${e.uniqueId}`,
    )
}
