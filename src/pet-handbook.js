import { readDraftField, markAchievementSource } from './dirty-rows.js'
import { createHash } from 'node:crypto'
import { petByGuid, petView } from './roster-draft.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { observeHandbookAppearance } from './pet-handbook-appearance.js'
import { isPetSignatureSkill } from './skills.js'
import { effectiveFormationManager } from './formation-scope.js'
import trialPolicy from '../configs/trial-handbook-policy.json' with { type: 'json' }
import { handbookObtainCount, handbookObtainSource } from './pet-handbook-obtains.js'

const caches = new WeakMap()
const warnedAmbiguities = new Set()
const value = (row, key) => row?.[key + '_id'] ?? row?.[key]
const ids = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
        .filter((n) => n !== 0)
const firstElement = (pet) => Number(String(value(pet, 'element') ?? '0').split('|')[0])
function catalog(tables) {
    if (caches.has(tables)) return caches.get(tables)
    const tasks = new Map(tables.get('iconography_task').map((r) => [r.id, r]))
    const effects = new Map(tables.get('iconography_type').map((r) => [r.id, r]))
    const conditions = new Set(tables.get('common_condition').map((r) => r.id))
    const pets = new Map(tables.get('pet').map((r) => [r.id, r]))
    const dimensions = tables.get('pet_learningenum').map((r) => r.attributeEnum)
    const favorLevels = new Set(tables.get('pet_favorability').map((r) => r.level))
    ensure(
        dimensions.length === 6 && new Set(dimensions).size === 6,
        'Invalid handbook aptitude dimensions',
        ErrorCode.GameConfig,
    )
    const plans = new Map(),
        levelsByPet = new Map()
    for (const row of tables.get('iconography_level')) {
        let group = levelsByPet.get(row.petid)
        if (!group) levelsByPet.set(row.petid, (group = []))
        group.push(row)
    }
    for (const pet of pets.values()) {
        if (pet.iconographyshow !== 1) continue
        const roots = ids(value(pet, 'iconographyTaskId'))
        if (!roots.length) continue
        const candidates = (levelsByPet.get(pet.id) ?? []).sort(
            (a, b) => a.iconographyLevel - b.iconographyLevel || a.id - b.id,
        )
        // Three current species have duplicate level keys. Lua takes a first
        // matching row; choose the lowest row ID deterministically and retain
        // the ambiguity for diagnostics rather than summing duplicate effects.
        const selected = new Map()
        for (const row of candidates) if (!selected.has(row.iconographyLevel)) selected.set(row.iconographyLevel, row)
        const levels = [...selected.values()]
        ensure(
            levels.length &&
                levels.every(
                    (r, i) =>
                        r.iconographyLevel === i + 1 &&
                        Number.isSafeInteger(r.exp) &&
                        (i === levels.length - 1 ? r.exp === 0 : r.exp > 0),
                ),
            'Invalid handbook level configuration',
            ErrorCode.GameConfig,
        )
        const visited = new Set(),
            chains = roots.map((root) => {
                const chain = []
                for (let id = root; id;) {
                    ensure(
                        Number.isSafeInteger(id) && id > 0 && !visited.has(id),
                        'Invalid handbook task chain',
                        ErrorCode.GameConfig,
                    )
                    visited.add(id)
                    const row = tasks.get(id),
                        parts = row && ids(row.taskcondition)
                    ensure(
                        row &&
                            parts.length === 3 &&
                            Number.isSafeInteger(parts[0]) &&
                            parts[0] > 0 &&
                            parts[1] === pet.id &&
                            Number.isSafeInteger(parts[2]) &&
                            parts[2] > 0 &&
                            Number.isSafeInteger(row.taskAward) &&
                            row.taskAward > 0,
                        'Invalid handbook task configuration',
                        ErrorCode.GameConfig,
                    )
                    ensure(conditions.has(parts[0]), 'Missing handbook condition definition', ErrorCode.GameConfig)
                    ensure(
                        [13051, 13052, 13081, 13127].includes(parts[0]),
                        'Handbook condition requires support',
                        ErrorCode.FunctionClosed,
                    )
                    ensure(
                        !chain.length || (chain.at(-1).kind === parts[0] && chain.at(-1).target < parts[2]),
                        'Handbook task thresholds are not increasing',
                        ErrorCode.GameConfig,
                    )
                    ensure(
                        parts[0] !== 13127 || favorLevels.has(parts[2]),
                        'Invalid handbook favor level threshold',
                        ErrorCode.GameConfig,
                    )
                    chain.push({ id, kind: parts[0], target: parts[2], xp: row.taskAward })
                    id = row.nextTaskId
                }
                return chain
            })
        for (const level of levels)
            for (const id of ids(level.attrReward)) {
                const effect = effects.get(id)
                ensure(effect, 'Missing handbook attribute reward', ErrorCode.GameConfig)
                ensure(
                    [5009, 5010].includes(effect.rewardtype),
                    'Handbook attribute reward requires support',
                    ErrorCode.FunctionClosed,
                )
                for (const term of String(effect.abilities || '')
                    .split('|')
                    .filter(Boolean)) {
                    const tuple = term.split('#').map(Number)
                    ensure(
                        tuple.length === 2 &&
                            Number.isSafeInteger(tuple[0]) &&
                            tuple[0] > 0 &&
                            Number.isSafeInteger(tuple[1]),
                        'Invalid handbook attribute amount',
                        ErrorCode.GameConfig,
                    )
                }
            }
        plans.set(pet.id, {
            pet,
            levels,
            chains,
            ambiguous: candidates.length !== levels.length,
            maxCasts: Math.max(
                0,
                ...chains
                    .flat()
                    .filter((r) => r.kind === 13081)
                    .map((r) => r.target),
            ),
        })
    }
    const data = { plans, effects, pets, dimensions, favorLevels }
    caches.set(tables, data)
    return data
}
export function handbookPlan(tables, id) {
    return catalog(tables).plans.get(id)
}
function wire(row) {
    return {
        pet_id: row.pet_id,
        tasks: row.tasks,
        lv: row.lv,
        exp: row.exp,
        had: row.had !== false,
        ...(row.survey_count !== undefined && { survey_count: row.survey_count }),
        rewarded_lv: row.rewarded_lv,
        colors: row.colors ?? [],
        colorfuls: row.colorfuls ?? [],
        report_reward_times: row.report_reward_times ?? 0,
        obtain_count: handbookObtainCount(row),
        source: handbookObtainSource(row),
        selected_colorful: row.selected_colorful ?? 0,
    }
}
// Retain retired and hidden rows in the save. The client resolves its pet
// template for every 11020 row, and 11021 claims all displayed levels at once.
function handbookRows(state, tables, selection) {
    const book = readDraftField(state, 'petHandbook') ?? {}
    const rows = []
    for (const id of selection ? new Set(selection) : Object.keys(book)) {
        const row = book[id]
        if (selection && row === undefined) continue
        ensure(
            Number.isSafeInteger(row?.pet_id) &&
                row.pet_id > 0 &&
                row.pet_id <= 0xffffffff &&
                String(row.pet_id) === String(id),
            'Invalid saved handbook identity',
            ErrorCode.GameConfig,
        )
        if (!tables || handbookPlan(tables, row.pet_id)) rows.push(row)
    }
    return rows
}
export function petHandbookSnapshot(state, selection = undefined, tables) {
    const rows = handbookRows(state, tables, selection)
    return { infos: rows.sort((a, b) => a.pet_id - b.pet_id).map(wire) }
}
export function markHandbookDirty(state, ...ids) {
    const pending = new Set(readDraftField(state, 'petHandbookDirtyIds') ?? [])
    for (const id of ids) pending.add(id)
    state.petHandbookDirtyIds = [...pending]
}
export function takePetHandbookSync(state, tables) {
    const pending = readDraftField(state, 'petHandbookDirtyIds')
    if (pending?.length === 0) return null
    state.petHandbookDirtyIds = []
    if (!pending) return null
    const delta = petHandbookSnapshot(state, pending, tables)
    return delta.infos.length ? delta : null
}
function minimumTalent(data, pet) {
    const levels = data.dimensions.map((attr) => pet.comprehension?.find((r) => r.attr_id === attr)?.level)
    return levels.every((n) => Number.isSafeInteger(n) && n > 0 && n <= 9) ? Math.min(...levels) : 0
}
function observedFavorLevel(data, plan, old, specimens) {
    const saved = old?.max_favor ?? 0
    ensure(
        saved === 0 || (Number.isSafeInteger(saved) && data.favorLevels.has(saved)),
        'Invalid saved handbook favor level',
        ErrorCode.GameConfig,
    )
    // The client sends favor_lv on individual pets, but receives handbook
    // counts/completion from the server. Its 13127 evaluator is not shipped.
    // Use actual same-species specimens as an observable lower bound, retain
    // witnessed attainment and explicit completed tasks, and invent no released
    // specimen's level or unseen official historical maximum.
    ensure(
        (old?.completed_tasks === undefined || Array.isArray(old.completed_tasks)) &&
            (old?.tasks === undefined || Array.isArray(old.tasks)),
        'Invalid saved handbook task history',
        ErrorCode.GameConfig,
    )
    const completed = new Set(old?.completed_tasks ?? [])
    for (const task of old?.tasks ?? []) if (task.complete === true) completed.add(task.task_id)
    return Math.max(
        saved,
        0,
        ...specimens.map((pet) =>
            Number.isSafeInteger(pet.favor_lv) && data.favorLevels.has(pet.favor_lv) ? pet.favor_lv : 0,
        ),
        ...plan.chains
            .flat()
            .filter((task) => task.kind === 13127 && completed.has(task.id))
            .map((task) => task.target),
    )
}
function rebuildBonuses(data, state) {
    const bonuses = { own: {}, elements: {} }
    for (const row of Object.values(state.petHandbook ?? {})) {
        const plan = data.plans.get(row.pet_id)
        if (!plan) continue
        for (const level of plan.levels.filter((l) => l.iconographyLevel <= row.lv))
            for (const id of ids(level.attrReward)) {
                const effect = data.effects.get(id),
                    target = effect.rewardtype === 5009 ? bonuses.own : bonuses.elements
                const key = effect.rewardtype === 5009 ? row.pet_id : firstElement(plan.pet)
                const attrs = (target[key] ??= {})
                for (const term of String(effect.abilities || '')
                    .split('|')
                    .filter(Boolean)) {
                    const [attr, amount] = term.split('#').map(Number)
                    attrs[attr] = (attrs[attr] ?? 0) + amount
                }
            }
    }
    state.petHandbookBonuses = bonuses
}
function handbookProgress(plan, old, metrics) {
    const active = [],
        completed = []
    let xp = 0
    for (const chain of plan.chains) {
        for (const task of chain)
            if (metrics[task.kind] >= task.target) {
                completed.push(task.id)
                xp += task.xp
            }
        const current = chain.find((t) => metrics[t.kind] < t.target) ?? chain.at(-1)
        active.push({
            task_id: current.id,
            count: Math.min(metrics[current.kind], current.target),
            complete: metrics[current.kind] >= current.target,
        })
    }
    let lv = 1,
        exp = xp
    while (lv < plan.levels.length && exp >= plan.levels[lv - 1].exp) {
        exp -= plan.levels[lv - 1].exp
        lv++
    }
    if (lv === plan.levels.length) exp = 0
    ensure(
        !old || (Number.isSafeInteger(old.rewarded_lv) && old.rewarded_lv >= 1 && old.rewarded_lv <= lv),
        'Invalid saved handbook reward progress',
        ErrorCode.GameConfig,
    )
    return { tasks: active, lv, exp, total_exp: xp, completed_tasks: completed }
}

// Observed maxima are retained after release/evolution. Old released pets
// have no recoverable training evidence and are not assigned invented values.
export function preparePetHandbook(tables, state, { force = false, only = undefined } = {}) {
    const records = readDraftField(state, 'recordPets') ?? [],
        revision = state.petRevision ?? 0,
        key = records.join(',')
    if (!only && !force && state.handbookObservedPetRevision === revision && state.handbookObservedRecords === key)
        return false
    if (!records.length && !Object.keys(state.petHandbook ?? {}).length) {
        state.petHandbook ??= {}
        state.petHandbookBonuses ??= { own: {}, elements: {} }
        state.handbookObservedPetRevision = revision
        state.handbookObservedRecords = key
        return false
    }
    const data = catalog(tables),
        owned = new Map()
    for (const pet of petView(state) ?? []) {
        if (pet.type === 2) continue
        if (!owned.has(pet.config_id)) owned.set(pet.config_id, [])
        owned.get(pet.config_id).push(pet)
    }
    // The current catalog may no longer include previously credited levels.
    let levelChanged = force || !readDraftField(state, 'petHandbookBonuses')
    const changed = []
    const rows = { ...(state.petHandbook ?? {}) }
    // 11020 also contains discovered species absent from 6517.record_pets.
    // Rebuild those on full recovery only, without granting ownership or
    // deriving training history from unrecorded (e.g. starter) specimens.
    const discovered = force
        ? new Set(
              Object.values(rows)
                  .filter((row) => row.had === false)
                  .map((row) => row.pet_id),
          )
        : null
    if (discovered?.size) for (const id of records) discovered.delete(id)
    const selected = Array.isArray(only) ? new Set(only) : only
    for (const id of discovered?.size ? [...records, ...discovered] : records) {
        if (selected && !selected.has(id)) continue
        const plan = data.plans.get(id)
        if (!plan) continue
        if (plan.ambiguous && !warnedAmbiguities.has(id)) {
            warnedAmbiguities.add(id)
            try {
                console.warn(
                    '[pet-handbook] ' +
                        JSON.stringify({
                            reason: 'duplicate_level_keys',
                            pet_id: id,
                            policy: 'lowest_row_id',
                            selected_rows: plan.levels.map((r) => r.id),
                        }),
                )
            } catch {
                /* Diagnostics do not block earned progress. */
            }
        }
        const old = rows[id],
            specimens = discovered?.has(id) ? [] : (owned.get(id) ?? [])
        const maxLevel = Math.max(
            old?.max_level ?? 0,
            0,
            ...specimens.map((p) => (Number.isSafeInteger(p.lv) && p.lv > 0 ? p.lv : 0)),
        )
        const maxTalent = Math.max(old?.max_talent ?? 0, 0, ...specimens.map((p) => minimumTalent(data, p)))
        const maxFavor = observedFavorLevel(data, plan, old, specimens)
        const casts = state.petHandbookCasts?.[id] ?? 0,
            metrics = { 13051: maxLevel, 13052: maxTalent, 13081: casts, 13127: maxFavor }
        const row = {
            ...old,
            ...observeHandbookAppearance(tables, plan.pet, old, specimens),
            ...(old?.had === false && !discovered?.has(id) && { had: true }),
            pet_id: id,
            ...handbookProgress(plan, old, metrics),
            rewarded_lv: old?.rewarded_lv ?? 1,
            max_level: maxLevel,
            max_talent: maxTalent,
            max_favor: maxFavor,
        }
        rows[id] = row
        if (!old || JSON.stringify(wire(old)) !== JSON.stringify(wire(row))) changed.push(id)
        if (!old || old.lv !== row.lv) levelChanged = true
    }
    state.petHandbook = rows
    if (changed.length) markHandbookDirty(state, ...changed)
    if (levelChanged) rebuildBonuses(data, state)
    if (!only) {
        state.handbookObservedPetRevision = revision
        state.handbookObservedRecords = key
    }
    return changed.length > 0
}
export function petHandbookAttributes(tables, state, pet, bonuses = readDraftField(state, 'petHandbookBonuses')) {
    const result = new Map()
    if (!bonuses || pet.type === 2) return result
    const element = firstElement(catalog(tables).pets.get(pet.config_id))
    for (const dict of [bonuses.own?.[pet.config_id], bonuses.elements?.[element]])
        for (const [key, amount] of Object.entries(dict ?? {}))
            result.set(Number(key), (result.get(Number(key)) ?? 0) + amount)
    return result
}
// Only used after the active formation, actor, signature slot and native
// start counter have been accepted. A borrowed template is never a specimen.
function inActiveTrial(state, pet) {
    if (trialPolicy.scope !== 'active-solo-trials' || state.multiCampaign?.duel_id) return false
    const manager = effectiveFormationManager(state, true)
    const group = manager?.groups.find((g) => g.id === manager.cur_group)
    if (!group?.heros.some((h) => h.pet_id === pet.guid && h.hero_id === pet.hero_id)) return false
    let roster
    if (manager.type === 8) {
        const run = state.cultTrial
        if (!(run.current_wave > 0) || run.status !== 2 || run.battle_complete) return false
        roster = run.pets
    } else {
        const trial = state.trialGroup
        if (manager.type !== 1 || manager.cur_group !== 0 || !trial) return false
        if (trial.story_campaign) {
            const run = state.storyCampaign
            if (run?.map_id !== state.world.map_id || run.status !== 2 || !run.loading_complete_at) return false
        }
        roster = trial.pets
    }
    return roster?.some((p) => p.guid === pet.guid && p.config_id === pet.config_id)
}

// On a current roster, a skill can only change the cast metric. Reuse the
// observed maxima instead of regrouping every specimen on every start.
function updateCastProgress(c, plan, old, casts) {
    const { state, tables } = c
    const id = old.pet_id
    const progress = handbookProgress(plan, old, {
        13051: old.max_level ?? 0,
        13052: old.max_talent ?? 0,
        13081: casts,
        13127: old.max_favor ?? 0,
    })
    state.petHandbookCasts = { ...state.petHandbookCasts, [id]: casts }
    state.petHandbook = { ...state.petHandbook, [id]: { ...old, ...progress } }
    markHandbookDirty(state, id)
    if (old.lv !== progress.lv) rebuildBonuses(catalog(tables), state)
    return true
}

export function recordHandbookSkill(c, pet, request, acceptedSignature = false) {
    const trial = pet.type === 2
    if (trial ? !acceptedSignature : !isPetSignatureSkill(pet, request.skill?.skill_id)) return false
    const id = pet.config_id
    const plan = handbookPlan(c.tables, id)
    const count = c.state.petHandbookCasts?.[id] ?? 0
    if (!plan || count >= plan.maxCasts) return false
    const old = readDraftField(c.state, 'petHandbook')?.[id]
    if (trial) return old?.pet_id === id && inActiveTrial(c.state, pet) && updateCastProgress(c, plan, old, count + 1)
    const records = readDraftField(c.state, 'recordPets') ?? []
    if (!records.includes(id) || petByGuid(c.state, pet.guid)?.config_id !== id) return false
    // Permanent partners keep the existing one-way start receipt contract.
    const index = String(request.verify_info?.battle_index ?? '0'),
        time = String(request.op_time ?? '0')
    const scope = c.connectionKey ?? c.requestKey?.split(':').slice(0, -2).join(':') ?? String(c.id ?? '')
    const raw =
        index !== '0' || time !== '0'
            ? `${scope}:${c.state.world.map_id}:${pet.guid}:${request.skill.skill_id}:${index}:${time}`
            : c.requestKey
    // Unidentified one-way starts are legal in the existing combat protocol.
    // Count the accepted invocation; reliable duplicate detection is impossible
    // without an index, time or request key. Do not invent a cooldown cutoff.
    if (raw) {
        const receipt = createHash('sha256').update(raw).digest('hex')
        if (c.state.petHandbookCastReceipts?.includes(receipt)) return false
        c.state.petHandbookCastReceipts = [...(c.state.petHandbookCastReceipts ?? []), receipt].slice(-256)
    }
    markAchievementSource(c.state, 'pet-signature-use')
    if (
        old?.pet_id === id &&
        old.had !== false &&
        c.state.handbookObservedPetRevision === (c.state.petRevision ?? 0) &&
        c.state.handbookObservedRecords === records.join(',')
    )
        return updateCastProgress(c, plan, old, count + 1)
    c.state.petHandbookCasts = { ...(c.state.petHandbookCasts ?? {}), [id]: count + 1 }
    preparePetHandbook(c.tables, c.state, { only: [id] })
    return true
}
export function handbookRewardPlan(tables, state) {
    const entries = handbookRows(state, tables)
    ensure(entries.length, 'No acquired pet handbook entries', ErrorCode.PetHandbookHaveNone)
    for (const row of entries) {
        const plan = handbookPlan(tables, row.pet_id)
        ensure(
            plan &&
                Number.isSafeInteger(row.lv) &&
                row.lv >= 1 &&
                row.lv <= plan.levels.length &&
                Number.isSafeInteger(row.rewarded_lv) &&
                row.rewarded_lv >= 1 &&
                row.rewarded_lv <= row.lv,
            'Invalid saved handbook reward progress',
            ErrorCode.GameConfig,
        )
    }
    const eligible = entries.filter((r) => r.lv > r.rewarded_lv)
    ensure(
        eligible.length,
        'No unclaimed handbook level rewards',
        entries.some((r) => r.lv > 1) ? ErrorCode.PetHandbookRewardClaimed : ErrorCode.PetHandbookLvNotReached,
    )
    return eligible.map((row) => ({
        row,
        rewards: handbookPlan(tables, row.pet_id)
            .levels.filter((l) => l.iconographyLevel > row.rewarded_lv && l.iconographyLevel <= row.lv)
            .map((l) => l.reward),
    }))
}
