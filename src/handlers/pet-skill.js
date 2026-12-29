import { ErrorCode } from '../error-codes.js'
import { requirePetFeedable, skillFailureRate } from '../pet-ability-decay.js'
import { parsePetGuid } from '../pet-guid.js'
import { editPet, petView } from '../roster-draft.js'
import { findActor } from '../roster-index.js'
import { ensure } from './common.js'
import { isRetiredTrialActor, temporaryPets } from '../trial-actors.js'
import { petComprehensionPlan } from '../pet-comprehension-training.js'
import { spend } from '../inventory.js'
import { petFavorPlan, applyPetFavorPlan } from '../pet-favor.js'
import { recordSuccessfulPetFruitUse } from '../pet-fruit-use-progress.js'
import { cultPreviewRoster } from '../cult-preview-initialization.js'
import { petGrade } from '../pets.js'
import { requirePlayerOutOfBattle } from '../player-battle-state.js'
export { skillFailureRate }
export function registerPetSkill(on) {
    on('LvUpComprehension', (c, r) => {
        requirePlayerOutOfBattle(c, 1015)
        const target = editPet(c.state, String(r.pet_id))
        ensure(target, 'Pet is not owned', ErrorCode.PetNotExist)
        ensure(c.tables.find('pet', target.config_id), 'Pet configuration unavailable', ErrorCode.PetConfNotExist)
        requirePetFeedable(c.tables, c.state, target)
        const training = petComprehensionPlan(c.tables, target, r.items ?? [])
        // Current Lua pet sync uses reason 162 to display fruit favor changes.
        const favor = petFavorPlan(c.tables, c.state, target, training.favor, 162, c.now)
        spend(c.state, training.costs, 0, c.now)
        const raised = training.comprehension.some((row, i) => row.level !== target.comprehension[i].level)
        target.comprehension = training.comprehension
        if (raised) target.grade = petGrade(c.tables, target)
        applyPetFavorPlan(c.state, target, favor)
        recordSuccessfulPetFruitUse(c.tables, c.state, target, training.costs, 'potential')
        c.state.petRevision = (c.state.petRevision ?? 0) + 1
        c.petGrowth = { guid: target.guid, favorChanged: favor.levels > 0, attributesChanged: raised }
        return {}
    })
    on(
        'SkillFailVec',
        (c, r) => {
            ensure(r.unit_id && r.unit_id !== '0', 'Missing pet identity', ErrorCode.InvalidArgument)
            if (isRetiredTrialActor(c.state, r.unit_id)) return
            const p =
                temporaryPets(c.state).find((p) => p.guid === r.unit_id) ??
                cultPreviewRoster(c)?.pets.find((p) => p.guid === r.unit_id) ??
                findActor(petView(c.state), String(r.unit_id))
            if (!p) {
                const { type } = parsePetGuid(r.unit_id)
                const code =
                    type === 9
                        ? ErrorCode.TrialPetNotExist
                        : type === 2 || type === 31
                          ? ErrorCode.PetNotExist
                          : ErrorCode.InvalidArgument
                ensure(false, 'Pet not owned', code)
            }
            const rate = skillFailureRate(c.tables, c.state, p)
            if (c.readSkillFailure) {
                // A positive rate needs RNG and a replay receipt. Clear a
                // previous failure queue once in the original write path.
                const prior = c.state.petSkillRolls?.[p.guid]
                if (rate || (prior && (prior.rate !== 0 || prior.fail_vec?.length))) return null
                c.push('SCProtoSkillFailVec', { unit_id: p.guid, success: true, fail_vec: [] })
                return
            }
            const records = (c.state.petSkillRolls ??= {})
            let record = records[p.guid]
            if (!c.requestKey || record?.request_key !== c.requestKey || record.rate !== rate) {
                // The wire format leaves the batch size to the server; 32 is local policy.
                record = {
                    request_key: c.requestKey,
                    rate,
                    success: rate === 0,
                    fail_vec: rate === 0 ? [] : Array.from({ length: 32 }, () => c.randomInt(10000) < rate),
                }
                records[p.guid] = record
            }
            c.push('SCProtoSkillFailVec', { unit_id: p.guid, success: record.success, fail_vec: record.fail_vec })
        },
        { local: true, planSync: true },
    )
}
