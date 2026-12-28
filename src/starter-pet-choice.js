import { petView } from './roster-draft.js'
import { isCanonicalPetGuid } from './pet-guid.js'
import { addItems } from './inventory.js'
import { GameError } from './handlers/common.js'
import policy from '../configs/starter-pet-choice-policy.json' with { type: 'json' }

const models = new WeakMap(),
    warned = new Set()
const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const positive = (v) => uint(v) && v > 0
const guid = (v) => typeof v === 'string' && /^[1-9][0-9]*$/.test(v) && BigInt(v) <= 0xffffffffffffffffn
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[starter-pet-choice] ' + JSON.stringify({ reason, action: 'preserve-unproven-data' }))
    } catch {
        /* Optional old-source diagnostics cannot block normal rewards. */
    }
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const relation = tables.get('game').find((r) => r.title === 'ITEM_TYPE_441_PET_ITEM_RELATION')
    const pairs = String(relation?.value ?? '')
        .split('|')
        .map((s) => s.split('#').map(Number))
    if (
        !pairs.length ||
        pairs.some((r) => r.length !== 2 || !r.every(positive)) ||
        new Set(pairs.map((r) => r[0])).size !== pairs.length ||
        new Set(pairs.map((r) => r[1])).size !== pairs.length
    )
        return null
    const byCustom = new Map()
    for (const [echo, custom] of pairs) {
        const pet = tables.find('pet_customized', custom)
        if (!pet || !tables.find('pet', pet.petId) || !tables.find('common_item', echo)) return null
        byCustom.set(custom, { custom_id: custom, pet_id: pet.petId, echo_id: echo })
    }
    const placeholders = new Set(
        tables
            .get('common_item')
            .filter(
                (r) =>
                    r.type === 441 &&
                    r.useType === 0 &&
                    String(r.useFunction).split('|').length === pairs.length &&
                    pairs.every(([echo]) => String(r.useFunction).split('|').map(Number).includes(echo)),
            )
            .map((r) => r.id),
    )
    const drops = new Map()
    for (const row of tables.get('drop')) {
        if (!drops.has(row.dropId)) drops.set(row.dropId, [])
        drops.get(row.dropId).push(row)
    }
    const choices = tables
        .get('playable')
        .filter((r) => r.type === 7)
        .map((r) => {
            const steps = String(r.stepRewards)
                .split('|')
                .map((s) => s.split('#').map(Number))
            const result = new Map()
            for (const [step, id, ...extra] of steps) {
                const rows = drops.get(id)
                if (
                    extra.length ||
                    result.has(step) ||
                    !positive(step) ||
                    step > r.stepMax ||
                    !positive(id) ||
                    !rows ||
                    rows.length !== 1
                )
                    return null
                const d = rows[0]
                if (
                    d.type !== 30 ||
                    !byCustom.has(d.itemId) ||
                    d.minValue !== 1 ||
                    d.maxValue !== 1 ||
                    !(d.weight > 0) ||
                    d.tacticsGroup ||
                    d.tacticsWeight ||
                    d.tacticsValue ||
                    d.allowanceValue ||
                    d.param ||
                    d.splitNum !== 1
                )
                    return null
                result.set(step, { drop_id: id, ...byCustom.get(d.itemId) })
            }
            return result.size === byCustom.size &&
                new Set([...result.values()].map((x) => x.custom_id)).size === byCustom.size
                ? { playable_id: r.id, steps: result }
                : null
        })
        .filter(Boolean)
    if (!placeholders.size || choices.length !== 1) return null
    const value = { ...choices[0], byCustom, placeholders }
    models.set(tables, value)
    return value
}
// Imported choices keep the original template through evolution. Follow
// the actual forward path only, never accept a sibling by group alone.
function matchesStarterForm(tables, original, current) {
    if (original === current) return true
    const ranks = tables.get('pet_rank'),
        seen = new Set()
    let id = original
    while (positive(id) && !seen.has(id)) {
        seen.add(id)
        const rows = ranks.filter((r) => r.petId === id)
        if (rows.length !== 1) return false
        id = rows[0].nextPetId
        if (!positive(id) || !tables.find('pet', id)) return false
        if (id === current) return true
    }
    return false
}
// A login explicitly names the chosen template. Only accept it alongside
// one matching owned partner. Never synthesize a task or playable receipt.
export function importStarterPetChoice(tables, state, syncs) {
    if (state.starterPetChoice !== undefined) return
    const ids = new Set(syncs.map((row) => row.first_choose_pet).filter(positive))
    if (ids.size !== 1) return
    const expected = model(tables)?.byCustom.get(ids.values().next().value)
    const marked = petView(state).filter((p) => p.is_initial_partner === true)
    const [pet] = marked
    if (
        !expected ||
        marked.length !== 1 ||
        !guid(pet.guid) ||
        !isCanonicalPetGuid(pet.guid, state.player.basic_info.id) ||
        pet.customized_id !== expected.custom_id ||
        !matchesStarterForm(tables, expected.pet_id, pet.config_id)
    )
        return
    state.starterPetChoice = {
        version: 1,
        owner_id: state.player.basic_info.id,
        proof: 'captured-6517',
        pet_guid: pet.guid,
        ...expected,
    }
}
function validChoice(tables, state, saved) {
    const m = model(tables)
    if (saved?.proof === 'captured-6517') {
        const choice = m?.byCustom.get(saved.custom_id)
        return (
            !!choice &&
            saved.version === 1 &&
            positive(saved.owner_id) &&
            saved.owner_id === state.player?.basic_info?.id &&
            guid(saved.pet_guid) &&
            saved.pet_id === choice.pet_id &&
            saved.echo_id === choice.echo_id
        )
    }
    const expected = m?.steps.get(saved?.step)
    return (
        !!expected &&
        saved?.version === 1 &&
        saved.owner_id === state.player?.basic_info?.id &&
        positive(saved.owner_id) &&
        positive(saved.task_id) &&
        uint(saved.epoch) &&
        guid(saved.pet_guid) &&
        saved.playable_id === m.playable_id &&
        ['accepted-fixed-choice', 'verified-legacy-choice'].includes(saved.proof) &&
        ['drop_id', 'custom_id', 'pet_id', 'echo_id'].every((key) => saved[key] === expected[key])
    )
}
export function starterPetChoice(tables, state) {
    const saved = state.starterPetChoice
    if (saved === undefined) return null
    if (validChoice(tables, state, saved)) return saved
    diagnose('unverifiable-saved-choice')
    return null
}
function choiceFromReceipt(tables, state, taskId, epoch, playId, receipt, proof) {
    const m = model(tables),
        expected = m?.steps.get(receipt?.step)
    if (
        !expected ||
        playId !== m.playable_id ||
        !positive(taskId) ||
        !uint(epoch) ||
        !guid(receipt.pet_guid) ||
        receipt.drop_id !== expected.drop_id
    )
        return null
    const pet = petView(state).find((p) => p.guid === receipt.pet_guid)
    if (!pet || pet.customized_id !== expected.custom_id || pet.config_id !== expected.pet_id) return null
    const groups = new Set(
        tables
            .get('pet_rank')
            .filter((r) => r.petId === pet.config_id)
            .map((r) => r.petGroup),
    )
    if (groups.size !== 1 || !groups.has(receipt.pet_group)) return null
    return {
        version: 1,
        owner_id: state.player.basic_info.id,
        proof,
        task_id: taskId,
        epoch,
        playable_id: playId,
        step: receipt.step,
        pet_guid: receipt.pet_guid,
        ...expected,
    }
}
export function sealStarterPetChoice(tables, state, taskId, epoch, playId, receipt) {
    if (state.starterPetChoice !== undefined) return false // First selection is immutable, including unknown versions.
    const saved = choiceFromReceipt(tables, state, taskId, epoch, playId, receipt, 'accepted-fixed-choice')
    if (!saved) {
        diagnose('accepted-choice-source-unavailable')
        return false
    }
    state.starterPetChoice = saved
    reconcileStarterEchoItems(tables, state)
    return true
}
export function prepareStarterPetChoice(tables, state) {
    if (state.starterPetChoice === undefined && policy.version === 1 && policy.legacyReceiptRecovery === true) {
        const candidates = []
        for (const [key, receipt] of Object.entries(state.playableChoiceReceipts ?? {})) {
            if (!/^\d+:\d+:\d+$/.test(key)) continue
            const [task, epoch, play] = key.split(':').map(Number)
            const saved = choiceFromReceipt(tables, state, task, epoch, play, receipt, 'verified-legacy-choice')
            if (saved) candidates.push(saved)
        }
        // Inventory alone, a selected group, or today's changed drop cannot
        // reconstruct an old choice. Multiple receipts do not imply ordering.
        if (candidates.length === 1) state.starterPetChoice = candidates[0]
        else if (candidates.length > 1) diagnose('ambiguous-legacy-choice')
    }
    return reconcileStarterEchoItems(tables, state)
}
export function starterEchoReward(tables, state, reward) {
    if (reward.itemtype !== 3 || tables.find('common_item', reward.itemid)?.type !== 441) return reward
    const m = model(tables),
        saved = starterPetChoice(tables, state)
    if (!saved || !m?.placeholders.has(reward.itemid)) {
        diagnose('reward-choice-unavailable-placeholder-retained')
        return reward // Preserve earned value instead of choosing an arbitrary pet or dropping the reward.
    }
    return { ...reward, itemid: saved.echo_id }
}
export function starterPetSync(tables, state, payload) {
    const saved = starterPetChoice(tables, state)
    if (!saved) return payload
    const result = { ...payload, first_choose_pet: saved.custom_id }
    const bag = payload?.pet_infos
    const index = bag?.pets?.findIndex((pet) => pet.guid === saved.pet_guid) ?? -1
    if (index >= 0 && !bag.pets[index].is_initial_partner) {
        const pet = { ...bag.pets[index], is_initial_partner: true }
        result.pet_infos = { ...bag, pets: bag.pets.with(index, pet) }
    }
    return result
}
export function reconcileStarterEchoItems(tables, state) {
    if (policy.version !== 1 || policy.legacyOwnedItemRepair !== true) return false
    const saved = starterPetChoice(tables, state),
        m = saved && model(tables)
    if (!m || state.inventoryVersion !== 1) return false
    const bag = state.player.sbag_infos.items,
        rows = bag.filter((r) => m.placeholders.has(r.itemid) && !r.deadtime)
    if (!rows.length) return false
    if (!guid(String(state.nextItemGuid))) {
        diagnose('item-identity-allocation-unavailable')
        return false
    }
    if (rows.some((r) => r.itemtype !== 3 || !positive(r.itemnum))) {
        diagnose('damaged-placeholder-inventory')
        return false
    }
    const count = rows.reduce((n, r) => n + r.itemnum, 0)
    const trial = {
        ...state,
        player: { ...state.player, sbag_infos: { ...state.player.sbag_infos, items: structuredClone(bag) } },
    }
    try {
        if (!positive(count)) {
            diagnose('placeholder-quantity-overflow')
            return false
        }
        addItems(trial, [{ itemtype: 3, itemid: saved.echo_id, itemnum: count }])
    } catch (error) {
        if (!(error instanceof GameError)) throw error
        diagnose('echo-inventory-conversion-unavailable')
        return false
    }
    trial.player.sbag_infos.items = trial.player.sbag_infos.items.filter(
        (r) => !m.placeholders.has(r.itemid) || r.deadtime,
    )
    // Replace existing entitlement, not a new acquisition/consumption event.
    // Expiring or unproven stacks stay untouched; no task history is backfilled.
    state.player.sbag_infos = trial.player.sbag_infos
    state.nextItemGuid = trial.nextItemGuid
    state.compatibilityDiagnostics ??= {}
    state.compatibilityDiagnostics.starterEchoItems = {
        version: 1,
        owner_id: saved.owner_id,
        source: 'verified-first-choice-and-owned-placeholder-stacks',
        echo_id: saved.echo_id,
        itemnum: count,
    }
    return true
}
