import policy from '../configs/teaching-vm-policy.json' with { type: 'json' }
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { enemyDefinition } from './enemy-state.js'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'
import { heroBattleConfig, heroModules } from './battle.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

export const currentTeachingShape = 'current-teaching-sequence-v1'
const uint = (n) => Number.isSafeInteger(n) && n >= 0
const positive = (n) => uint(n) && n > 0
const uuid = (value) =>
    typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 0xffffffffffffffffn
const retryElements = (rule) => new Set(rule.ops.filter((op) => op.retry).map((op) => op.retry.absentElementId))
const composite = (op) => ['any-of', 'all-of', 'branch-sum'].includes(op.kind)
const minimumReceipts = (op) =>
    op.kind === 'wait'
        ? 0
        : op.kind === 'branch-sum'
          ? Math.ceil(op.count / Math.max(...op.children.map((child) => child.increment)))
          : op.count

function controllingId(state) {
    const manager = activeFormationManager(state)
    return manager?.groups.find((group) => group.id === manager.cur_group)?.control
}

function presenceContractAvailable(contract) {
    return (
        contract?.shape === 'current-lasting-stack-presence-v1' &&
        contract.elementType === 15 &&
        contract.combineType === 4 &&
        contract.sourceType === 'Azur.Core.MMap.ConfigTStackElementParams' &&
        contract.initialOperation === 1 &&
        contract.retirementOperation === 2 &&
        contract.incomingOperation === 7 &&
        contract.sourceHashes &&
        Object.values(contract.sourceHashes).length > 0 &&
        Object.values(contract.sourceHashes).every((hash) => /^[0-9a-f]{64}$/.test(hash))
    )
}

function itemSkillProducerAvailable(op) {
    const producer = op.skillProducer,
        binding = producer?.sourceBinding
    return (
        producer?.shape === 'current-local-and-owned-item-skill-v1' &&
        binding?.kind === 'battlefield-item-skill' &&
        [binding.itemId, binding.slot, binding.skillId].every(positive) &&
        binding.skillId === op.id &&
        [1, 11].includes(binding.itemType ?? 1) &&
        producer.sourceHashes &&
        Object.values(producer.sourceHashes).length > 0 &&
        Object.values(producer.sourceHashes).every((hash) => /^[0-9a-f]{64}$/.test(hash))
    )
}

function itemSkillMatches(c, actorId, event, op) {
    const binding = op.skillProducer.sourceBinding
    if (event.unitId === '0') {
        const match = /^local-item:([1-9]\d{0,19})$/.exec(actorId)
        return (
            !!match &&
            match[1] === event.verificationIndex &&
            BigInt(match[1]) <= 0xffffffffffffffffn &&
            Number.isInteger(event.sourceType) &&
            event.sourceType >= 0 &&
            event.sourceType <= 12
        )
    }
    if (event.unitId !== actorId || !/^[1-9]\d{0,19}$/.test(actorId) || BigInt(actorId) >> 56n !== 17n) return false
    const battle = c.state.combat,
        record = battle?.summons?.[actorId]
    if (
        (c.combatSessionId && battle.summonSession !== c.combatSessionId) ||
        record?.unit_id !== actorId ||
        record.campaign_instance !== c.state.storyCampaign.instance_id ||
        record.summon_type !== 2 ||
        record.config_id !== binding.itemId ||
        record.removed ||
        !positive(record.created_at) ||
        record.created_at < c.state.storyCampaign.start_time
    )
        return false
    const visited = new Set([actorId])
    let parent = record.owner_id
    while (parent && !visited.has(parent)) {
        if (currentTeachingActor(c.tables, c.state, parent)?.entityType === 1) return true
        visited.add(parent)
        const owner = battle.summons[parent]
        if (
            !owner ||
            owner.unit_id !== parent ||
            owner.campaign_instance !== c.state.storyCampaign.instance_id ||
            owner.removed ||
            !positive(owner.created_at) ||
            owner.created_at < c.state.storyCampaign.start_time
        )
            return false
        parent = owner.owner_id
    }
    return false
}

function elementProducerAvailable(op) {
    const contract = op.elementContract
    if (
        !contract ||
        !positive(contract.elementType) ||
        !uint(contract.combineType) ||
        !contract.sourceHashes ||
        !Object.values(contract.sourceHashes).length ||
        !Object.values(contract.sourceHashes).every((hash) => /^[0-9a-f]{64}$/.test(hash))
    )
        return false
    const operations = JSON.stringify(op.networkOperations)
    if (contract.shape === 'current-instant-local-layer-control-add-v1')
        return (
            contract.runtimeIsLasting === false &&
            contract.serializedIsLasting === false &&
            contract.elementType === 14 &&
            contract.combineType === 3 &&
            contract.sourceType === 'Azur.Core.MMap.ConfigTLayerControlElementParams' &&
            operations === '[1]'
        )
    if (contract.shape === 'current-instant-local-freeze-frame-add-v1')
        return (
            contract.runtimeIsLasting === false &&
            contract.serializedIsLasting === false &&
            contract.elementType === 10 &&
            contract.combineType === 1 &&
            contract.sourceType === 'Azur.Core.MMap.ConfigTFreezeFrameElementParams' &&
            operations === '[1]'
        )
    if (contract.shape === 'current-lasting-stack-incoming-local-add-v1') {
        const binding = contract.sourceBinding
        return (
            contract.runtimeIsLasting === true &&
            contract.elementType === 15 &&
            contract.combineType === 4 &&
            contract.sourceType === 'Azur.Core.MMap.ConfigTStackElementParams' &&
            operations === '[1,7]' &&
            binding?.kind === 'trial-pet-skill' &&
            binding.directTarget === 1 &&
            [binding.customizedId, binding.petId, binding.skillId, binding.slot].every(positive)
        )
    }
    if (contract.shape === 'current-lasting-initial-local-add-v1')
        return contract.runtimeIsLasting === true && operations === '[1]'
    if (contract.shape === 'current-instant-local-damage-add-v1')
        return (
            contract.runtimeIsLasting === false &&
            contract.elementType === 1 &&
            contract.sourceType === 'Azur.Core.MMap.ConfigTDamageElementParams' &&
            operations === '[1]'
        )
    // OnExecuteNormalElement sends the incoming instance (ldarg.1), with its
    // own UID, before old.Combine(incoming). This is distinct from op3 layers
    // on the existing instance and op10 remote snapshots. matches still needs
    // a fresh UID and the current run, executor and authored sequence.
    return (
        contract.shape === 'current-lasting-incoming-local-add-v1' &&
        contract.runtimeIsLasting === true &&
        contract.elementType === 8 &&
        contract.sourceType === 'Azur.Core.MMap.ConfigTBuffElementParams' &&
        operations === '[1,7]'
    )
}

function trialPetElementMatches(state, executorId, binding) {
    if (binding?.kind !== 'trial-pet-skill') return true
    const manager = activeFormationManager(state),
        group = manager?.groups.find((row) => row.id === manager.cur_group)
    if (!group || group.control !== executorId) return false
    return group.heros.some(
        (slot) =>
            slot.hero_id === executorId &&
            (state.trialGroup?.pets ?? []).some(
                (pet) =>
                    pet.guid === slot.pet_id &&
                    pet.hero_id === executorId &&
                    pet.type === 2 &&
                    pet.customized_id === binding.customizedId &&
                    pet.config_id === binding.petId &&
                    pet.inherent_skills?.some(
                        (skill) => skill.skill_slot === binding.slot && skill.skill_id === binding.skillId,
                    ),
            ),
    )
}

export function currentTeachingReceipt(rule, actor, event) {
    validate(rule)
    if (event.kind === 'element' && retryElements(rule).has(event.element?.buff?.cfg_id))
        return `${event.element.op === 2 ? 'd' : 'p'}:${event.element.uniqueId}`
    if (event.kind !== 'skill') return `e:${event.element?.uniqueId}`
    // Keep the persisted identities of the three original profiles unchanged.
    if (
        rule.ops.some((op) => op.kind === 'skill-slot') &&
        !rule.ops.some((op) => ['skill', 'any-of', 'all-of'].includes(op.kind))
    )
        return `s:${actor}:${event.cast}`
    // WaitReleaseSkill compares both skillId and subSkillIndex. SendSkillStart
    // timestamps each report, rather than providing a parent-cast identity.
    // Distinct predicates remain distinct even within the same millisecond.
    return `s:${actor}:${event.id}:${event.index}:${event.cast}`
}

function formation(state) {
    const manager = activeFormationManager(state)
    const group = manager?.groups.find((g) => g.id === manager.cur_group)
    if (!group || !state.trialGroup?.story_campaign || !positive(state.trialGroup.current_group_id)) return null
    const ids = new Set(group.heros.map((slot) => slot.hero_id))
    const heroes = temporaryHeroes(state).filter((h) => ids.has(h.guid))
    if (!heroes.length) return null
    return {
        heroes,
        key: JSON.stringify({
            group: state.trialGroup.current_group_id,
            heroes: heroes.map((h) => [h.guid, h.conf_id]).sort(),
        }),
    }
}

// EEntityType is not FightObjType. Current enums are Hero1, Player10,
// Pet11, Monster14. BuffService.CovertUidToFightUid encodes the local Player
// as FO_Player24, independently of its currently controlled Hero UUID.
export function currentTeachingActor(tables, state, uuid) {
    return resolveActor(tables, state, uuid, formation(state))
}

// A single observation may check several predicates. The roster must be
// re-read on the next event, including after a mid-course trial change.
function resolveActor(tables, state, uuid, team) {
    const id = String(uuid ?? '0')
    if (!/^[1-9]\d*$/.test(id)) return null
    if (!team) return null
    const hero = team.heroes.find((h) => h.guid === id)
    if (hero) return { id, entityType: 1, heroId: hero.conf_id }
    const account = state.player.basic_info.id
    if (positive(account) && id === ((24n << 56n) | BigInt(account)).toString()) return { id, entityType: 10 }
    const kind = Number(BigInt(id) >> 56n)
    if ([3, 4, 7].includes(kind)) {
        const activation = state.combat?.enemyActivations?.[combatEnemyRoot(id)]
        const object = Number(BigInt(id) & 0xffffffffn)
        if (activation?.active === false || state.worldObjects?.[state.world.map_id + ':' + object]?.active === false)
            return null
        const enemy = enemyDefinition(tables, state, id)
        if (enemy && !enemy.npc_duel) return { id, entityType: 14 }
    }
    return null
}

function validate(rule) {
    ensure(
        rule.sourceShape === currentTeachingShape &&
            (rule.producerContractsRequired === undefined || rule.producerContractsRequired === true) &&
            rule.proofPolicy === policy.id &&
            /^[0-9a-f]{64}$/.test(rule.sourceSha256) &&
            Array.isArray(rule.ops) &&
            rule.ops.length > 0 &&
            rule.ops.length <= 128,
        'Current teaching proof rule is malformed',
        ErrorCode.GameConfig,
    )
    if (rule.requiredItemSkills !== undefined) {
        const skillOps = rule.ops.flatMap((op) => (composite(op) ? op.children : [op]))
        ensure(
            Array.isArray(rule.requiredItemSkills) &&
                rule.requiredItemSkills.length > 0 &&
                rule.requiredItemSkills.every(positive) &&
                new Set(rule.requiredItemSkills).size === rule.requiredItemSkills.length &&
                rule.requiredItemSkills.every((id) =>
                    skillOps.some((op) => op.kind === 'skill' && op.id === id && itemSkillProducerAvailable(op)),
                ),
            'Current teaching required item skill producer is unavailable',
            ErrorCode.GameConfig,
        )
    }
    for (const [opIndex, op] of rule.ops.entries()) {
        ensure(op && typeof op === 'object', 'Current teaching trigger is malformed', ErrorCode.GameConfig)
        if (op.retry !== undefined) {
            const reset = rule.ops[op.retry?.resetTo]
            ensure(
                ['skill', 'element'].includes(op.kind) &&
                    op.count === 1 &&
                    op.window === undefined &&
                    uint(op.retry?.resetTo) &&
                    op.retry.resetTo < opIndex &&
                    reset?.kind === 'skill' &&
                    reset.count === 1 &&
                    reset.window === undefined &&
                    reset.retry === undefined &&
                    positive(op.retry.milliseconds) &&
                    positive(op.retry.absentElementId) &&
                    op.retry.subject === 'controlling' &&
                    presenceContractAvailable(op.retry.elementContract),
                'Current teaching conditional retry contract is malformed',
                ErrorCode.GameConfig,
            )
        }
        if (op.kind === 'wait') {
            ensure(positive(op.milliseconds), 'Current teaching wait is malformed', ErrorCode.GameConfig)
            continue
        }
        ensure(positive(op.count), 'Current teaching trigger count is malformed', ErrorCode.GameConfig)
        if (op.kind === 'skill') {
            ensure(positive(op.id) && uint(op.index), 'Current teaching exact skill is malformed', ErrorCode.GameConfig)
            if (op.window !== undefined) {
                const arm = rule.ops[opIndex - 1]
                ensure(
                    op.count === 1 &&
                        op.window.mode === undefined &&
                        op.window?.resetTo === opIndex - 1 &&
                        positive(op.window.milliseconds) &&
                        arm?.kind === 'element' &&
                        arm.count === 1 &&
                        elementProducerAvailable(arm),
                    'Current teaching skill window is malformed',
                    ErrorCode.GameConfig,
                )
            }
            if (op.skillProducer !== undefined)
                ensure(
                    itemSkillProducerAvailable(op),
                    'Current teaching skill producer is unavailable',
                    ErrorCode.GameConfig,
                )
        } else if (op.kind === 'branch-sum')
            ensure(
                op.count <= 32 &&
                    Array.isArray(op.children) &&
                    op.children.length >= 2 &&
                    op.children.length <= 16 &&
                    op.children.every(
                        (child) =>
                            child?.kind === 'element' &&
                            positive(child.id) &&
                            child.count === 1 &&
                            positive(child.increment) &&
                            child.increment <= 32 &&
                            child.window === undefined &&
                            child.retry === undefined &&
                            Array.isArray(child.executorTypes) &&
                            child.executorTypes.length > 0 &&
                            child.executorTypes.every(positive) &&
                            elementProducerAvailable(child),
                    ) &&
                    new Set(op.children.map((child) => child.id)).size === op.children.length,
                'Current teaching branch counter contract is malformed',
                ErrorCode.GameConfig,
            )
        else if (op.kind === 'all-of')
            ensure(
                Array.isArray(op.children) &&
                    op.children.length >= 2 &&
                    op.children.length <= 16 &&
                    op.children.every(
                        (child) =>
                            child?.kind === 'skill' &&
                            positive(child.id) &&
                            uint(child.index) &&
                            positive(child.count) &&
                            child.count <= 32 &&
                            child.window === undefined &&
                            child.skillProducer === undefined,
                    ) &&
                    new Set(op.children.map((child) => `${child.id}:${child.index}`)).size === op.children.length &&
                    op.count === op.children.reduce((total, child) => total + child.count, 0),
                'Current teaching parallel skill contract is malformed',
                ErrorCode.GameConfig,
            )
        else if (op.kind === 'any-of')
            ensure(
                op.count === 1 &&
                    Array.isArray(op.children) &&
                    op.children.length >= 2 &&
                    op.children.length <= 16 &&
                    new Set(op.children.map((child) => child?.kind)).size === 1 &&
                    op.children.every(
                        (child) =>
                            child &&
                            positive(child.id) &&
                            child.count === 1 &&
                            ((child.kind === 'skill' &&
                                uint(child.index) &&
                                (child.skillProducer === undefined || itemSkillProducerAvailable(child))) ||
                                (child.kind === 'element' &&
                                    Array.isArray(child.executorTypes) &&
                                    child.executorTypes.length > 0 &&
                                    child.executorTypes.every(positive) &&
                                    elementProducerAvailable(child))),
                    ) &&
                    new Set(op.children.map((child) => `${child.kind}:${child.id}:${child.index}`)).size ===
                        op.children.length,
                'Current teaching alternative trigger contract is malformed',
                ErrorCode.GameConfig,
            )
        else if (op.kind === 'skill-slot')
            ensure(uint(op.slot), 'Current teaching skill slot is malformed', ErrorCode.GameConfig)
        else if (op.kind === 'element') {
            ensure(
                positive(op.id) &&
                    Array.isArray(op.executorTypes) &&
                    op.executorTypes.length > 0 &&
                    op.executorTypes.every(positive),
                'Current teaching executor predicate is malformed',
                ErrorCode.GameConfig,
            )
            if (
                rule.producerContractsRequired ||
                op.elementContract ||
                rule.ops.some((candidate) => candidate?.kind === 'skill' || candidate?.kind === 'any-of')
            )
                ensure(
                    elementProducerAvailable(op),
                    'Current teaching element producer contract is unavailable',
                    ErrorCode.GameConfig,
                )
            if (op.window !== undefined) {
                const arm = rule.ops[opIndex - 1]
                ensure(
                    op.window?.mode === 'count-before-timeout' &&
                        op.count >= 2 &&
                        op.count <= 16 &&
                        op.window.resetTo === opIndex - 1 &&
                        positive(op.window.milliseconds) &&
                        arm?.kind === 'element' &&
                        arm.count === 1 &&
                        arm.id === op.id &&
                        JSON.stringify(arm.executorTypes) === JSON.stringify(op.executorTypes) &&
                        elementProducerAvailable(arm) &&
                        elementProducerAvailable(op),
                    'Current teaching element count window is malformed',
                    ErrorCode.GameConfig,
                )
            }
        } else if (op.kind === 'attack-hit')
            ensure(
                positive(op.actor?.heroId) &&
                    positive(op.requiredTag) &&
                    Array.isArray(op.damageTypes) &&
                    op.damageTypes.length > 0 &&
                    op.damageTypes.every(positive) &&
                    rule.damageElements &&
                    typeof rule.damageElements === 'object',
                'Current teaching damage predicate is unavailable',
                ErrorCode.GameConfig,
            )
        else ensure(false, 'Current teaching trigger is not implemented', ErrorCode.InvalidLogic)
    }
    ensure(
        rule.ops.reduce((n, op) => n + (op.kind === 'wait' ? 0 : op.count), 0) <= policy.maxReceipts,
        'Current teaching trigger sequence exceeds receipt capacity',
        ErrorCode.GameConfig,
    )
    ensure(rule.ops[0].kind !== 'wait', 'Current teaching initial wait is unsupported', ErrorCode.InvalidLogic)
}

function proof(state, row, rule, team = formation(state)) {
    validate(rule)
    const run = state.storyCampaign
    if (
        !run ||
        !team ||
        !positive(run.instance_id) ||
        run.status !== 2 ||
        state.world.map_id !== run.map_id ||
        state.combat?.map_id !== run.map_id
    )
        return null
    const p = state.combat?.teachingProof?.[row.id]
    if (!p || p.instance !== run.instance_id || p.map !== run.map_id || p.source !== rule.sourceSha256) return null
    ensure(
        p.version === 3 &&
            p.policy === policy.id &&
            uint(p.op) &&
            p.op <= rule.ops.length &&
            uint(p.count) &&
            uint(p.last_event_ms) &&
            uint(p.not_before_ms) &&
            p.not_before_ms >= p.last_event_ms &&
            Array.isArray(p.receipts) &&
            p.receipts.length <= policy.maxReceipts &&
            p.receipts.every((key) => typeof key === 'string') &&
            new Set(p.receipts).size === p.receipts.length &&
            p.receipts.length >= rule.ops.slice(0, p.op).reduce((n, op) => n + minimumReceipts(op), 0) + p.count &&
            (p.op === rule.ops.length ? p.count === 0 : p.count < rule.ops[p.op].count),
        'Current teaching proof state is malformed',
        ErrorCode.GameConfig,
    )
    const window = rule.ops[p.op]?.window
    const retry = rule.ops[p.op]?.retry
    const conditionIds = retryElements(rule)
    ensure(
        (retry ? uint(p.retry_at_ms) : p.retry_at_ms === undefined) &&
            (conditionIds.size
                ? Array.isArray(p.condition_elements) &&
                  p.condition_elements.length <= policy.maxReceipts &&
                  p.condition_elements.every(
                      (element) => uuid(element?.uid) && uuid(element.target) && conditionIds.has(element.id),
                  ) &&
                  new Set(p.condition_elements.map((element) => element.uid)).size === p.condition_elements.length
                : p.condition_elements === undefined),
        'Current teaching conditional retry state is malformed',
        ErrorCode.GameConfig,
    )
    const parallel = ['all-of', 'branch-sum'].includes(rule.ops[p.op]?.kind) ? rule.ops[p.op] : null
    ensure(
        parallel
            ? Array.isArray(p.child_counts) &&
                  p.child_counts.length === parallel.children.length &&
                  p.child_counts.every(
                      (count, index) =>
                          uint(count) &&
                          count <= (parallel.kind === 'branch-sum' ? parallel.count : parallel.children[index].count),
                  ) &&
                  p.child_counts.reduce((total, count) => total + count, 0) === p.count &&
                  (parallel.kind !== 'branch-sum' ||
                      p.child_counts.reduce(
                          (total, count, index) => total + count * parallel.children[index].increment,
                          0,
                      ) < parallel.count)
            : p.child_counts === undefined,
        'Current teaching parallel skill state is malformed',
        ErrorCode.GameConfig,
    )
    ensure(
        window
            ? (window.mode === 'count-before-timeout' || p.count === 0) &&
                  uint(p.window_until_ms) &&
                  p.window_until_ms > p.last_event_ms
            : p.window_until_ms === undefined,
        'Current teaching window state is malformed',
        ErrorCode.GameConfig,
    )
    // A different formation is not allowed to inherit facts, even if an actor
    // happens to reuse a config identity. A new run has its own instance scope.
    return p.formation === team.key ? p : null
}

function matches(c, team, event, op, rule, actorId) {
    if (composite(op)) return op.children.some((child) => matches(c, team, event, child, rule, actorId))
    if (op.kind === 'skill') {
        if (event.kind !== 'skill' || event.id !== op.id || event.index !== op.index) return false
        if (op.skillProducer) return itemSkillMatches(c, actorId, event, op)
        if (!uuid(String(actorId))) return false
        const hero = team.heroes.find((h) => h.guid === String(actorId))
        if (!hero) return false
        return heroModules(c.tables, c.state, hero).modules.some((module) =>
            module.sub_modules.some((sub) => sub.skills?.skills.some((skill) => skill.skill_id === event.id)),
        )
    }
    if (op.kind === 'skill-slot') {
        // Current SendSkillStart060007b4 does not populate SkillInfo.slot;
        // protobuf defaults it to0. Infer that absent hint from the actual
        // published module, while rejecting contradictory nonzero hints.
        if (
            event.kind !== 'skill' ||
            !uuid(String(actorId)) ||
            (event.slot !== undefined && event.slot !== 0 && event.slot !== op.slot)
        )
            return false
        const hero = team.heroes.find((h) => h.guid === String(actorId))
        if (!hero) return false
        const skills = heroModules(c.tables, c.state, hero).modules.flatMap((m) =>
            m.sub_modules.flatMap((s) => s.skills?.skills ?? []),
        )
        const battleInfo = heroBattleConfig(c.tables, hero)
        return skills.some((skill) => {
            if (skill.skill_slot !== op.slot) return false
            if (skill.skill_id === event.id) return true
            // Same canonical variant already published by heroSkills. A
            // reported slot cannot make an arbitrary skill an entry203 cast.
            return (
                battleInfo &&
                Math.floor(skill.skill_id / 100) === battleInfo.id &&
                Math.floor(battleInfo.id / 100) * 100 + (skill.skill_id % 100) === event.id &&
                skills.some((published) => published.skill_id === event.id)
            )
        })
    }
    const element = event.element
    if (!element || !(op.networkOperations ?? [1]).includes(element.op) || !event.fresh) return false
    if (op.kind === 'element') {
        const executor = resolveActor(c.tables, c.state, element.buff?.executor_id, team)
        return (
            element.buff?.cfg_id === op.id &&
            executor &&
            op.executorTypes.includes(executor.entityType) &&
            trialPetElementMatches(c.state, executor.id, op.elementContract?.sourceBinding)
        )
    }
    if (op.kind === 'attack-hit') {
        const attacker = resolveActor(c.tables, c.state, element.buff?.attacker_id, team)
        // The outbound producer requires a valid Alive executor before packing
        // this event, independently of WaitAttackHit's attacker predicate.
        const executor = resolveActor(c.tables, c.state, element.buff?.executor_id, team)
        const entry = rule.damageElements[element.buff?.cfg_id]
        ensure(
            !entry || (Array.isArray(entry.variants) && entry.variants.length > 0) || entry.kind === 'damage',
            'Current teaching damage variants are malformed',
            ErrorCode.GameConfig,
        )
        const variants = entry?.variants?.map((variant) => variant.config) ?? (entry?.kind === 'damage' ? [entry] : [])
        ensure(
            variants.every(
                (config) =>
                    Array.isArray(config?.tags) &&
                    config.tags.every(Number.isSafeInteger) &&
                    Number.isSafeInteger(config.damageType),
            ),
            'Current teaching damage parameters are malformed',
            ErrorCode.GameConfig,
        )
        return (
            !!executor &&
            attacker?.heroId === op.actor.heroId &&
            variants.length > 0 &&
            variants.every(
                (config) => config.tags?.includes(op.requiredTag) && op.damageTypes.includes(config.damageType),
            )
        )
    }
    return false
}

export function observeCurrentTeachingProof(c, actorId, event, key, row, rule) {
    validate(rule)
    const ms = c.arena_now_ms
    const run = c.state.storyCampaign
    const team = formation(c.state)
    if (
        !positive(run?.instance_id) ||
        !uint(ms) ||
        !team ||
        run.status !== 2 ||
        c.state.world.map_id !== run.map_id ||
        c.state.combat?.map_id !== run.map_id
    )
        return
    ensure(positive(run.start_time), 'Current teaching start time is malformed', ErrorCode.GameConfig)
    // Current SendSkillStart and MultipleSyncElement carry an absolute operation
    // time. It scopes observations to the admitted runtime; elapsed waits still
    // use only the injected server clock, never a client-supplied timestamp.
    const rawStamp = event.kind === 'skill' ? event.stamp : event.element?.verify_info?.op_time
    if (rawStamp === undefined || String(rawStamp) === '0') return
    const stamp = String(rawStamp)
    ensure(
        /^[1-9]\d*$/.test(stamp) && BigInt(stamp) <= 0xffffffffffffffffn,
        'Current teaching operation time is malformed',
        ErrorCode.GameConfig,
    )
    const rawBarrier = String(c.state.combat.runtimeActivatedAtMs ?? '0')
    ensure(/^\d+$/.test(rawBarrier), 'Current teaching runtime time is malformed', ErrorCode.GameConfig)
    const barrier = BigInt(rawBarrier)
    if (BigInt(stamp) < barrier || BigInt(stamp) < BigInt(run.start_time) * 1000n) return
    const epoch = c.state.teachingObservationEpoch
    if (epoch) {
        ensure(
            positive(epoch.instance) &&
                positive(epoch.map) &&
                /^[0-9a-f]{64}$/.test(epoch.source) &&
                typeof epoch.floor_ms === 'string' &&
                /^\d+$/.test(epoch.floor_ms) &&
                typeof epoch.high_water_ms === 'string' &&
                /^\d+$/.test(epoch.high_water_ms) &&
                BigInt(epoch.high_water_ms) >= BigInt(epoch.floor_ms) &&
                BigInt(epoch.high_water_ms) <= 0xffffffffffffffffn,
            'Current teaching observation epoch is malformed',
            ErrorCode.GameConfig,
        )
    }
    const sameEpoch =
        epoch?.instance === run.instance_id && epoch.map === run.map_id && epoch.source === rule.sourceSha256
    let floor = sameEpoch ? BigInt(epoch.floor_ms) : barrier
    if (!sameEpoch && epoch && BigInt(epoch.high_water_ms) >= floor) floor = BigInt(epoch.high_water_ms) + 1n
    if (BigInt(stamp) < floor) return
    const prior = proof(c.state, row, rule, team)
    const old = c.state.combat?.teachingProof?.[row.id]
    if (old?.instance === run.instance_id && old.map === run.map_id && old.source === rule.sourceSha256 && !prior)
        return
    if (prior?.blocked || (prior && ms < prior.last_event_ms)) return
    const conditionIds = retryElements(rule)
    const condition =
        event.kind === 'element' &&
        conditionIds.has(event.element?.buff?.cfg_id) &&
        [1, 2, 7].includes(event.element.op) &&
        resolveActor(c.tables, c.state, event.element.tar_id, team)?.entityType === 1
    if (!condition && !rule.ops.some((op) => matches(c, team, event, op, rule, actorId))) return
    // Injection UID and cast identity are bounded receipts. A previously
    // observed future-stage event stays consumed when that stage later opens.
    if (prior?.receipts.includes(key)) return
    if (
        event.kind === 'skill' &&
        key !== `s:${actorId}:${event.cast}` &&
        prior?.receipts.includes(`s:${actorId}:${event.cast}`)
    )
        return
    // Old any-of proofs collapsed all indices into this four-part identity.
    // Preserve those saved facts without rewriting provenance or counting a
    // replay of that old report as a new index-specific observation.
    if (
        event.kind === 'skill' &&
        rule.ops.some((op) => op.kind === 'any-of' && op.children.some((child) => child.id === event.id)) &&
        prior?.receipts.includes(`s:${actorId}:${event.id}:${event.cast}`)
    )
        return
    const receipts = [...(prior?.receipts ?? []), key]
    if (receipts.length > policy.maxReceipts) {
        c.state.combat.teachingProof = {
            ...c.state.combat.teachingProof,
            [row.id]: { ...prior, blocked: true, blocked_reason: 'receipt-capacity-exceeded' },
        }
        return
    }
    let op = prior?.op ?? 0
    let count = prior?.count ?? 0
    let childCounts = prior?.child_counts?.slice()
    let deadline = prior?.not_before_ms ?? ms
    let retryAt = prior?.retry_at_ms
    let conditionElements = (prior?.condition_elements ?? []).map((element) => ({ ...element }))
    if (condition) {
        const element = event.element
        if (element.op === 1 && event.fresh && !(prior?.receipts ?? []).includes(`d:${element.uniqueId}`))
            conditionElements.push({ uid: element.uniqueId, id: element.buff.cfg_id, target: element.tar_id })
        else if (element.op === 2)
            conditionElements = conditionElements.filter((known) => known.uid !== element.uniqueId)
        // op7 describes an incoming temporary instance before Combine. Its
        // later OnReset(op2) must not remove the retained original instance.
    }
    const activeRetry = rule.ops[op]?.retry
    if (
        activeRetry &&
        ms >= retryAt &&
        !conditionElements.some(
            (element) => element.id === activeRetry.absentElementId && element.target === controllingId(c.state),
        )
    ) {
        op = activeRetry.resetTo
        count = 0
        childCounts = undefined
        retryAt = undefined
        deadline = ms
    }
    let windowUntil = prior?.window_until_ms,
        refreshed = false
    const activeWindow = rule.ops[op]?.window
    if (activeWindow && ms >= deadline) {
        if (ms >= windowUntil) {
            op = activeWindow.resetTo
            count = 0
            windowUntil = undefined
            deadline = ms
        } else if (
            activeWindow.mode !== 'count-before-timeout' &&
            matches(c, team, event, rule.ops[activeWindow.resetTo], rule, actorId)
        ) {
            windowUntil = ms + activeWindow.milliseconds
            refreshed = true
        }
    }
    if (!refreshed && ms >= deadline && matches(c, team, event, rule.ops[op] ?? {}, rule, actorId)) {
        if (['all-of', 'branch-sum'].includes(rule.ops[op].kind)) {
            childCounts ??= rule.ops[op].children.map(() => 0)
            const index = rule.ops[op].children.findIndex((child) => matches(c, team, event, child, rule, actorId))
            if (rule.ops[op].kind === 'branch-sum' || childCounts[index] < rule.ops[op].children[index].count) {
                childCounts[index]++
                count++
            }
        } else count++
        const completed =
            rule.ops[op].kind === 'branch-sum'
                ? childCounts.reduce(
                      (total, value, index) => total + value * rule.ops[op].children[index].increment,
                      0,
                  ) >= rule.ops[op].count
                : count === rule.ops[op].count
        if (completed) {
            count = 0
            childCounts = undefined
            op++
            deadline = ms
            while (rule.ops[op]?.kind === 'wait') deadline += rule.ops[op++].milliseconds
            windowUntil = rule.ops[op]?.window ? ms + rule.ops[op].window.milliseconds : undefined
            retryAt = rule.ops[op]?.retry ? ms + rule.ops[op].retry.milliseconds : undefined
        }
    }
    if (rule.ops[op]?.retry) retryAt ??= ms + rule.ops[op].retry.milliseconds
    if (['all-of', 'branch-sum'].includes(rule.ops[op]?.kind)) childCounts ??= rule.ops[op].children.map(() => 0)
    ensure(uint(deadline), 'Current teaching wait exceeds clock range', ErrorCode.GameConfig)
    ensure(retryAt === undefined || uint(retryAt), 'Current teaching retry exceeds clock range', ErrorCode.GameConfig)
    ensure(
        windowUntil === undefined || uint(windowUntil),
        'Current teaching window exceeds clock range',
        ErrorCode.GameConfig,
    )
    c.state.combat.teachingProof = {
        ...c.state.combat.teachingProof,
        [row.id]: {
            version: 3,
            policy: policy.id,
            formation: team.key,
            instance: run.instance_id,
            map: run.map_id,
            source: rule.sourceSha256,
            op,
            count,
            receipts,
            last_event_ms: Math.max(prior?.last_event_ms ?? 0, ms),
            not_before_ms: Math.max(deadline, ms),
            ...(windowUntil !== undefined ? { window_until_ms: windowUntil } : {}),
            ...(childCounts !== undefined ? { child_counts: childCounts } : {}),
            ...(conditionIds.size ? { condition_elements: conditionElements } : {}),
            ...(retryAt !== undefined ? { retry_at_ms: retryAt } : {}),
        },
    }
    c.state.teachingObservationEpoch = {
        instance: run.instance_id,
        map: run.map_id,
        source: rule.sourceSha256,
        floor_ms: floor.toString(),
        high_water_ms: (epoch && BigInt(epoch.high_water_ms) > BigInt(stamp)
            ? BigInt(epoch.high_water_ms)
            : BigInt(stamp)
        ).toString(),
    }
}

export function currentTeachingProofReady(state, row, rule, nowMs) {
    const p = proof(state, row, rule)
    return !!p && !p.blocked && p.op === rule.ops.length && uint(nowMs) && nowMs >= p.not_before_ms
}

// The blueprint may report its final UI target before the FSM's final wait and
// StoryKillReq. This only admits a pending intent; kill/reward readiness retains
// the deadline above. Intermediate waits still leave a trigger op outstanding.
export function currentTeachingIntentReady(state, row, rule) {
    const p = proof(state, row, rule)
    return !!p && !p.blocked && p.op === rule.ops.length
}
