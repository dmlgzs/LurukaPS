import catalog from '../configs/current-hit-sp.json' with { type: 'json' }
import { currentElementParameters } from './combat-break.js'
import { breakActor } from './combat-break-properties.js'
import { registeredWorldSummonChain } from './damage-owner.js'
import { arenaFormulaExpression, evaluateArenaFormula } from './npc-kibo-formulas.js'
import { claimSpExecution, diagnoseSpRecovery, spParty, spSourceParameter } from './combat-hit-sp.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

ensure(
    JSON.stringify(catalog.directFields) ===
        '["formulaId","A","enhanceable","shareType","petShareType","mainPetShareType"]' &&
        catalog.direct &&
        Object.values(catalog.direct).every(
            (r) =>
                Array.isArray(r) &&
                r.length === 6 &&
                Number.isSafeInteger(r[0]) &&
                Number.isFinite(r[1]) &&
                typeof r[2] === 'boolean' &&
                r.slice(3).every((v) => Number.isInteger(v) && v >= 0 && v <= 2),
        ),
    'Direct SP configuration is malformed',
    ErrorCode.GameConfig,
)
const F = Math.fround,
    bindings = new WeakMap()
function amountFormula(c, id) {
    let known = bindings.get(c.tables)
    if (!known) bindings.set(c.tables, (known = new Map()))
    if (!known.has(id))
        known.set(
            id,
            c.tables.find('element_formula', id)?.functionOutput === 'A' && arenaFormulaExpression(id) === 'A',
        )
    return known.get(id)
}

export function prepareDirectSp(c, e, energy) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel || ![1, 7].includes(e.op)) return null
    const buff = e.buff,
        row = catalog.direct[buff?.cfg_id]
    if (!row) return null
    const owner = buff.executor_id,
        param = buff.source_behavior_id,
        ids = spParty(c).ids,
        attacker = ids.has(buff.attacker_id) ? buff.attacker_id : registeredWorldSummonChain(c, buff.attacker_id)?.owner
    if (
        owner !== e.tar_id ||
        !ids.has(owner) ||
        !energy.specs.has(owner) ||
        !attacker ||
        !ids.has(attacker) ||
        !spSourceParameter(param) ||
        param === '0' ||
        !amountFormula(c, row[0])
    ) {
        diagnoseSpRecovery('unverified-direct-sp-source')
        return null
    }
    // Local Add/Combine is queued AFTER BeforeExecute succeeds and BEFORE
    // Execute. Re-rolling its probability would discard already-admitted gains.
    // RemoteAdd10 does not establish that execution fact.
    if (!claimSpExecution(c, owner, e.verify_info?.battle_index)) return null
    const source = breakActor(c, buff.source_id),
        skill = buff.from_params ?? 0,
        parameters = currentElementParameters(
            c,
            buff.cfg_id,
            { functionParams: [row[1]] },
            skill,
            source?.skills?.[skill] ?? 1,
        ),
        base = evaluateArenaFormula(row[0], { parameter: (index) => parameters[index] }),
        delta = row[2] ? F(base * F(1 + energy.property(owner, 105))) : base,
        share = row[3],
        petShare = row[4],
        mainShare = row[5]
    return {
        owner,
        param,
        interval: 0,
        base,
        delta,
        pet: base,
        petUseAtkUp: false,
        sharePercent: share === 2 ? 1 : share === 1 ? catalog.global.shareEnergyPercent : 0,
        // These fallbacks intentionally test shareType, matching SpElement.Execute.
        petSharePercent: petShare === 2 ? 1 : share === 1 ? catalog.global.petShareEnergyPercent : 0,
        mainPetSharePercent: mainShare === 2 ? 1 : share === 1 ? catalog.global.petShareEnergyPercent : 0,
    }
}
