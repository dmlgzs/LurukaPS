import { petView } from './roster-draft.js'
import policy from '../configs/mount-satiety-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { isCurrentMountAction } from './mount-action-lifecycle.js'
import { parsePetGuid } from './pet-guid.js'
import { petModelEligibility } from './pet-model-eligibility.js'
import { debitMountPetSatiety } from './production-work.js'
import { workFraction } from './production-work-fractions.js'
import { homeBuffRate } from './home-buffs.js'
import { mountSpeedBand } from './mount-speed.js'
import { findActor } from './roster-index.js'
import { consumeMountSnacks, snackBagsSnapshot } from './snack-bags.js'

export function settleMountActionSatiety(c, pet, action) {
    if (
        !policy.enabled ||
        !isCurrentMountAction(c, pet.guid) ||
        pet.conf_id ||
        pet.type !== 1 ||
        pet.work_status ||
        pet.trial ||
        pet.trail ||
        pet.is_trial ||
        pet.abyss
    )
        return false
    const id = parsePetGuid(pet.guid)
    if (
        id.type !== 2 ||
        id.ownerId !== c.state.player.basic_info.id ||
        !petModelEligibility(c.tables, pet.config_id).eligible
    )
        return false
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.approved === true &&
            policy.costScale === 1000000 &&
            policy.cost === 'current-table-raw-units-per-accepted-action' &&
            policy.wire === 'floor-preserve-fraction' &&
            policy.insufficient === 'clamp-zero-preserve-action' &&
            policy.automaticFood === 'below-threshold-slot-order-whole-portions-stop-at-threshold' &&
            policy.automaticTrigger === 'positive-cost-current-mounted-action-only',
        'Mount satiety policy model is unavailable',
        ErrorCode.FunctionClosed,
    )
    const field = { 1: 'jumpCost', 2: 'dashCost', 3: 'skillCost' }[action],
        raw = c.tables.find('mount', pet.config_id)?.[field],
        cost = Math.round(raw * policy.costScale)
    ensure(
        Number.isFinite(raw) && raw >= 0 && Number.isSafeInteger(cost) && cost >= 0 && (raw === 0 || cost > 0),
        'Mount action satiety cost is malformed',
        ErrorCode.GameConfig,
    )
    if (!cost) return false
    // 5015 is an additive technology discount in basis points. Keep the
    // fractional debit intact until the shared pet ledger projects its uint.
    const saving = homeBuffRate(c.tables, c.state, 5015)
    ensure(
        Number.isSafeInteger(saving) && saving >= 0 && saving <= 10000,
        'Invalid mount satiety saving',
        ErrorCode.GameConfig,
    )
    if (saving === 10000) return false
    const before = pet.satiety_val
    const debit = saving
        ? workFraction(cost * (10000 - saving), policy.costScale * 10000)
        : workFraction(cost, policy.costScale)
    debitMountPetSatiety(c.state, pet.guid, debit)
    const food = consumeMountSnacks(c, pet.guid),
        updated = findActor(petView(c.state), pet.guid),
        after = updated.satiety_val
    if (
        before !== after &&
        mountSpeedBand(c.tables, pet.config_id, before) !== mountSpeedBand(c.tables, pet.config_id, after)
    )
        c.mountSpeedChanged = updated
    if (before !== after || food) c.state.petRevision = (c.state.petRevision ?? 0) + 1
    if (food) {
        c.pushBefore('CSProtoAllSnackBagInfoSync', snackBagsSnapshot(c.tables, c.state, c.now))
        c.pushBefore('CSProtoSnackBagCostNotify', food)
    }
    return true
}
