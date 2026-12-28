import { catchCardDefinition } from './pet-catch-policy.js'
import { spend } from './inventory.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { constrainedEggPools } from './egg-pools.js'
import { planHatchCardAppearance, applyHatchCardAppearance } from './hatch-card-appearance.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
export function hatchCardSyncFields(tables, state) {
    const id = state.hatchDefaultCatchCardId ?? 0
    ensure(uint(id), 'Malformed saved default hatch card', ErrorCode.GameConfig)
    if (id) {
        ensure(
            tables.find('common_item', id)?.type === 410,
            'Saved default hatch card is not a configured card',
            ErrorCode.GameConfig,
        )
        hatchCardDefinition(tables, id)
    }
    return { default_catch_card_id: id }
}
function savedEggCard(tables, egg) {
    const id = egg.catch_card_id ?? 0
    ensure(uint(id), 'Malformed saved egg hatch card', ErrorCode.GameConfig)
    if (id) {
        ensure(
            tables.find('common_item', id)?.type === 410,
            'Saved egg hatch card is not a configured card',
            ErrorCode.GameConfig,
        )
        hatchCardDefinition(tables, id)
    }
    return id
}
function stock(state, id, now) {
    return state.player.sbag_infos.items
        .filter((row) => row.itemid === id && (!row.deadtime || row.deadtime > now))
        .reduce((n, row) => n + row.itemnum, 0)
}
export function hatchCardDefinition(tables, id) {
    const row = catchCardDefinition(tables, id)
    ensure(
        Number.isInteger(row.config.StarColorProb) &&
            row.config.StarColorProb >= 0 &&
            row.config.StarColorProb <= 10000 &&
            typeof row.config.StarColorParam === 'string' &&
            typeof row.config.colorParam === 'string',
        'Malformed hatch card appearance configuration',
        ErrorCode.GameConfig,
    )
    return row
}
function compatible(tables, egg, card) {
    const ids = egg.egg_affix ?? []
    ensure(
        Array.isArray(ids) && ids.every((id) => uint(id) && id > 0),
        'Malformed hatch egg affixes',
        ErrorCode.GameConfig,
    )
    if (card.config.StarColorProb === 10000) {
        const guaranteed = ids.some((id) => {
            const affix = tables.find('egg_affix', id)
            ensure(affix, 'Missing egg affix configuration', ErrorCode.GameConfig)
            return affix.type === 2 && [4, 6].includes(affix.affixtype)
        })
        ensure(!guaranteed, 'Guaranteed star-color egg cannot use a star-color card', ErrorCode.StarColrCardUnMatched)
    }
}
export function setDefaultHatchCard(c, id) {
    hatchCardDefinition(c.tables, id)
    if (hatchCardSyncFields(c.tables, c.state).default_catch_card_id === id) return false
    ensure(stock(c.state, id, c.now) > 0, 'Hatch card is not owned', ErrorCode.ItemNotEnough)
    c.state.hatchDefaultCatchCardId = id
    return true
}
export function setEggHatchCard(c, eggGuid, id) {
    ensure(uint(eggGuid) && eggGuid > 0, 'Invalid egg identity', ErrorCode.InvalidArgument)
    const egg = (c.state.petEggs ?? []).find((row) => row.guid === eggGuid)
    ensure(egg, 'Pet egg not owned', ErrorCode.EggNotExist)
    const card = hatchCardDefinition(c.tables, id)
    compatible(c.tables, egg, card)
    ensure(!egg.lock_state, 'Pet egg is locked', ErrorCode.EggIsLock)
    ensure(uint(egg.hatch_state ?? 0) && (egg.hatch_state ?? 0) <= 3, 'Malformed hatch state', ErrorCode.GameConfig)
    if (savedEggCard(c.tables, egg) === id) return false
    ensure(egg.hatch_state !== 3, 'Egg has already finished hatching', ErrorCode.PetEggHatchStateFinish)
    ensure(
        !egg.hatch_state && !egg.hatch_build_guid,
        'Egg is already assigned to incubation',
        ErrorCode.PetEggHatchStateIn,
    )
    ensure(stock(c.state, id, c.now) > 0, 'Hatch card is not owned', ErrorCode.ItemNotEnough)
    egg.catch_card_id = id
    return true
}
function receipts(state) {
    const value = state.hatchCardReceipts
    ensure(
        value === undefined || (value && typeof value === 'object' && !Array.isArray(value)),
        'Malformed hatch card receipts',
        ErrorCode.GameConfig,
    )
    return value ?? {}
}
export function reserveHatchCard(c, egg, buildGuid, productGuid, seed) {
    const id = savedEggCard(c.tables, egg) || hatchCardSyncFields(c.tables, c.state).default_catch_card_id,
        card = hatchCardDefinition(c.tables, id)
    compatible(c.tables, egg, card)
    const special =
        card.config.StarColorProb !== 0 || card.config.StarColorParam !== '' || card.config.colorParam !== ''
    const appearance = special
        ? planHatchCardAppearance(
              c.tables,
              card,
              constrainedEggPools(c.tables, egg.configid, c.state.eggHatchConstraints?.[egg.guid]).groups.flatMap((g) =>
                  g.candidates.map((p) => p.id),
              ),
              seed,
          )
        : null
    const key = buildGuid + ':' + productGuid,
        previous = receipts(c.state)[key]
    ensure(!previous, 'Hatch card product identity is already used', ErrorCode.GameConfig)
    spend(c.state, new Map([[id, 1]]), 0, c.now)
    const value = {
        version: appearance ? 2 : 1,
        build_guid: buildGuid,
        product_guid: productGuid,
        egg_guid: egg.guid,
        item_id: id,
        consumed_at: c.now,
        status: 'queued',
        ...(appearance ? { appearance_plan: appearance } : {}),
    }
    c.state.hatchCardReceipts = { ...receipts(c.state), [key]: value }
    egg.catch_card_id = id
    return { version: value.version, item_id: id, receipt_key: key }
}
function boundRecord(state, job, buildGuid) {
    if (job.hatch_card === undefined) {
        // Explicit previous accepted-job contract; a marked current job cannot
        // silently fall back after losing its payment binding.
        ensure(job.hatch_card_version === undefined, 'Current hatch job lost its payment binding', ErrorCode.GameConfig)
        return null
    }
    ensure([1, 2].includes(job.hatch_card_version), 'Invalid hatch card job contract', ErrorCode.GameConfig)
    const binding = job.hatch_card
    ensure(
        binding &&
            binding.version === job.hatch_card_version &&
            uint(binding.item_id) &&
            binding.item_id > 0 &&
            typeof binding.receipt_key === 'string',
        'Malformed saved hatch card binding',
        ErrorCode.GameConfig,
    )
    const record = receipts(state)[binding.receipt_key]
    ensure(
        record &&
            record.version === binding.version &&
            uint(record.consumed_at) &&
            record.build_guid === buildGuid &&
            binding.receipt_key === record.build_guid + ':' + record.product_guid &&
            record.product_guid === job.guid &&
            record.egg_guid === job.eggGuid &&
            record.item_id === binding.item_id &&
            record.status === 'queued',
        'Hatch card payment receipt mismatch',
        ErrorCode.GameConfig,
    )
    ensure(
        record.version !== 2 || record.appearance_plan?.item_id === record.item_id,
        'Special hatch card lost its accepted appearance plan',
        ErrorCode.GameConfig,
    )
    return record
}
export function settleHatchCardAppearance(c, job, pet, buildGuid) {
    const record = boundRecord(c.state, job, buildGuid)
    return record?.version === 2
        ? applyHatchCardAppearance(c.tables, pet, record.appearance_plan, job.pet_generation?.revision)
        : null
}
export function completeHatchCard(state, job, pet, buildGuid, appearance) {
    const record = boundRecord(state, job, buildGuid)
    if (!record) return null
    const binding = job.hatch_card
    if (pet) {
        ensure(
            record.version !== 2 ||
                (appearance?.model === record.appearance_plan.model && appearance.pet_id === pet.config_id),
            'Special hatch card appearance was not settled',
            ErrorCode.GameConfig,
        )
        pet.catch_item = binding.item_id
        record.status = 'claimed'
        record.pet_guid = pet.guid
        if (appearance) record.appearance_result = appearance
    } else record.status = 'cancelled'
    if (record.version === 2) {
        // Full per-species plans are needed only while this job can settle.
        // Retain the source/model and result without an ever-growing copy of
        // every possible species' color pool in terminal payment receipts.
        record.appearance_model = record.appearance_plan.model
        record.appearance_source = record.appearance_plan.source
        delete record.appearance_plan
    }
    return { ...record }
}
