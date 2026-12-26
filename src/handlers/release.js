import { ensurePetNotInKiboTour } from '../kibo-tour-ledger.js'
import { ErrorCode } from '../error-codes.js'
import { petInActiveNpcDuel } from '../npc-kibo-duel.js'
import { ensure } from './common.js'
import { grantRewards } from '../rewards.js'
import { petRefundPlan, petReleaseRewards, releaseBonus } from '../pet-release.js'
import { batchReleaseColorRewards } from '../pet-release-colors.js'
import { releaseLedger } from '../release-ledger.js'
import { initializePetStarSoulProgress } from '../pet-star-soul-progress.js'
import { cancelRemovedMutationPet } from '../pet-mutation-state.js'
import { detachDisplayedPets } from '../home-pet-show-state.js'
import { petView, heroView } from '../roster-draft.js'
import { readDraftBranch, readDraftField } from '../dirty-rows.js'

function selection(ids, limit, code) {
    ensure(Array.isArray(ids) && ids.length > 0, 'Empty release selection', ErrorCode.InvalidArgument)
    ensure(Number.isSafeInteger(limit) && limit > 0, 'Invalid release batch limit', ErrorCode.GameConfig)
    ensure(ids.length <= limit, 'Too many release selections', code)
    const selected = new Set(ids)
    ensure(selected.size === ids.length, 'Duplicate release selection', ErrorCode.InvalidArgument)
    return selected
}
function selectedRows(rows, ids) {
    const found = new Map()
    for (const row of rows) {
        if (!ids.has(row.guid)) continue
        ensure(!found.has(row.guid), 'Ambiguous release identity', ErrorCode.GameConfig)
        found.set(row.guid, row)
    }
    return found
}
export function registerRelease(on, tables) {
    const setting = (title) => tables.get('game').find((row) => row.title === title)?.value
    const hour = Number(setting('DAILY_REFRESH_TIME') ?? 4)
    const petLimit = Number(setting('PET_FREE_MAXNUMBER')),
        eggLimit = Number(setting('PETEGG_FREE_MAXNUMBER'))
    on('DelPet', (c, r) => {
        const ids = selection(r.pet_list, petLimit, ErrorCode.DelPetNumMax)
        const selected = selectedRows(petView(c.state), ids)
        const equipped = new Set(heroView(c.state).map((hero) => hero.pet_id))
        const stationed = new Set(
            (readDraftField(readDraftBranch(c.state, 'home'), 'builds') ?? []).map((build) => build.station_pet_guid),
        )
        const pets = r.pet_list.map((id) => {
            const pet = selected.get(id)
            ensure(pet, 'Pet not owned', ErrorCode.PetNotExist)
            ensurePetNotInKiboTour(c.state, pet.guid)
            ensure(!petInActiveNpcDuel(c.state, pet.guid), 'Pet is in the active duel roster', ErrorCode.PetInBattle)
            const config = tables.find('pet', pet.config_id)
            ensure(config, 'Pet configuration missing', ErrorCode.PetConfNotExist)
            ensure(config.isRelease === 1 && !pet.can_not_release, 'Pet cannot be released', ErrorCode.PetCanNotRelease)
            ensure(!pet.is_lock, 'Pet is locked', ErrorCode.PetIsLock)
            ensure((!pet.hero_id || pet.hero_id === '0') && !equipped.has(id), 'Pet is equipped', ErrorCode.PetInHero)
            ensure(
                !pet.roulette_pos && String(c.state.world.mount) !== pet.guid,
                'Pet is assigned as a mount',
                ErrorCode.PetInRoultte,
            )
            ensure(
                !pet.work_status && !pet.work_build && !pet.station_lock && !stationed.has(id),
                'Pet is stationed',
                ErrorCode.PetIsWorking,
            )
            return pet
        })
        const ledger = releaseLedger(c.state, 'pet', c.now, hour),
            rewards = new Map()
        const merge = (rows) => {
            for (const row of rows) {
                const key = row.itemtype + ':' + row.itemid
                const existing = rewards.get(key)
                if (existing) existing.itemnum += row.itemnum
                else rewards.set(key, { ...row })
            }
        }
        const plan = petRefundPlan(tables)
        let eligible = 0
        for (const pet of pets) {
            const result = petReleaseRewards(tables, pet, plan)
            merge(result.rewards)
            if (result.bonusEligible) eligible++
        }
        merge(batchReleaseColorRewards(tables, pets))
        merge(releaseBonus(tables, 'pet', ledger, eligible))
        // Migrate surviving trained instances before removal on a legacy
        // account's first request; already recorded attainments remain intact.
        initializePetStarSoulProgress(tables, c.state)
        const granted = grantRewards(tables, c.state, [...rewards.values()])
        if (detachDisplayedPets(c, r.pet_list)) c.state.homeRevision = (c.state.homeRevision ?? 0) + 1
        c.state.pets = c.state.pets.filter((p) => !ids.has(p.guid))
        for (const id of ids) if (c.state.hatchAptitudeOrigins) delete c.state.hatchAptitudeOrigins[id]
        for (const id of ids) cancelRemovedMutationPet(c.state, String(id), c.now)
        c.state.petRevision = (c.state.petRevision || 0) + 1
        ledger.lastTime = c.now
        c.state.releaseLedgers ??= {}
        c.state.releaseLedgers.pet = ledger
        c.push('CSProtoSyncPlayerData', c.state.player)
        return { rewards: granted }
    })
    on('DelEgg', (c, r) => {
        const ids = selection(r.egg_list, eggLimit, ErrorCode.DelEggNumMax)
        const eggs = selectedRows(readDraftField(c.state, 'petEggs') ?? [], ids)
        const incubating = new Set()
        for (const queue of Object.values(readDraftField(readDraftBranch(c.state, 'home'), 'productionJobs') ?? {}))
            for (const job of queue) if (job.eggGuid) incubating.add(job.eggGuid)
        for (const id of ids) {
            const egg = eggs.get(id)
            ensure(egg, 'Egg not owned', ErrorCode.EggNotExist)
            ensure(!egg.lock_state, 'Egg is locked', ErrorCode.EggIsLock)
            ensure(
                !egg.hatch_state && !egg.hatch_build_guid && !incubating.has(id),
                'Egg is incubating',
                ErrorCode.EggInHatch,
            )
        }
        const ledger = releaseLedger(c.state, 'egg', c.now, hour),
            granted = grantRewards(tables, c.state, releaseBonus(tables, 'egg', ledger, ids.size))
        c.state.petEggs = c.state.petEggs.filter((e) => !ids.has(e.guid))
        for (const id of ids) {
            if (c.state.eggOutcomes) delete c.state.eggOutcomes[id]
            if (c.state.eggGenerationSeeds) delete c.state.eggGenerationSeeds[id]
            if (c.state.eggGenerationVersions) delete c.state.eggGenerationVersions[id]
            if (c.state.eggAffixProbabilityPlans) delete c.state.eggAffixProbabilityPlans[id]
            if (c.state.eggAptitudePlans) delete c.state.eggAptitudePlans[id]
            if (c.state.eggHatchConstraints) delete c.state.eggHatchConstraints[id]
        }
        c.state.eggRevision = (c.state.eggRevision || 0) + 1
        ledger.lastTime = c.now
        c.state.releaseLedgers ??= {}
        c.state.releaseLedgers.egg = ledger
        c.push('CSProtoSyncPlayerData', c.state.player)
        return { rewards: granted }
    })
}
