import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { requirePetModel } from './pet-model-eligibility.js'
import { homeBuildingAvailability } from './home-building-availability.js'
import { isCanonicalPetGuid } from './pet-guid.js'
import { ensurePetNotInKiboTour } from './kibo-tour-ledger.js'
import { clearPetShowBindings, displayedPetGuid } from './home-pet-show-state.js'

export function registerHomePetShow(on, tables) {
    on('HomePetShowSet', (c, request) => {
        const mapId = Number(tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
        ensure(
            Number.isSafeInteger(mapId) && mapId > 0,
            'Home scene configuration is unavailable',
            ErrorCode.GameConfig,
        )
        ensure(c.state.world.map_id === mapId, 'Pet display requires the owned home scene', ErrorCode.PlayerNotInHome)
        const home = c.state.home
        ensure(
            home === undefined ||
                (home &&
                    Array.isArray(home.builds) &&
                    (home.storedBuilds === undefined || Array.isArray(home.storedBuilds))),
            'Saved home building list is malformed',
            ErrorCode.GameConfig,
        )
        const matches = home?.builds.filter((build) => build.guid === request.build_guid) ?? []
        ensure(matches.length > 0, 'Display building instance is not owned', ErrorCode.HomeBuildGuidInvild)
        ensure(matches.length === 1, 'Display building identity is ambiguous', ErrorCode.GameConfig)
        const build = matches[0],
            availability = homeBuildingAvailability(tables, build.build_id)
        ensure(availability.available, 'Retired display building is not supported', ErrorCode.FunctionClosed)
        ensure(availability.group.type === 66, 'Building is not a current pet display', ErrorCode.BuildTypeNotMatch)
        ensure(
            build.status === 1 && build.locate,
            'Display building is not placed and ready',
            ErrorCode.HomeBuildInvalidStatus,
        )
        const id = String(request.pet_guid ?? '0'),
            oldId = displayedPetGuid(build),
            chosen = id === '0' ? null : c.state.pets.find((pet) => pet.guid === id)
        ensure(id === '0' || chosen, 'Display pet is not owned', ErrorCode.PetNotExist)
        if (chosen) {
            ensure(
                isCanonicalPetGuid(id, c.id) &&
                    !chosen.trial &&
                    !chosen.trail &&
                    !chosen.is_trial &&
                    !chosen.abyss &&
                    chosen.type !== 2,
                'Temporary pet cannot be displayed',
                ErrorCode.PetNotExist,
            )
            requirePetModel(tables, chosen)
            ensurePetNotInKiboTour(c.state, id)
            ensure(
                !(chosen.work_status ?? 0) && !chosen.work_build,
                'Working pet cannot be displayed',
                ErrorCode.PetIsWorking,
            )
        }
        // Do not silently resolve an ambiguous/torn two-sided relationship.
        for (const guid of new Set([oldId, id].filter((value) => value !== '0'))) {
            const owned = c.state.pets.find((pet) => pet.guid === guid),
                refs = [...home.builds, ...(home.storedBuilds ?? [])].filter((row) => displayedPetGuid(row) === guid),
                pointer = owned?.show_build_guid ?? 0
            ensure(
                owned &&
                    Number.isSafeInteger(pointer) &&
                    pointer >= 0 &&
                    pointer <= 0xffffffff &&
                    refs.length <= 1 &&
                    pointer === (refs[0]?.guid ?? 0),
                'Saved pet display relationship is damaged',
                ErrorCode.GameConfig,
            )
        }
        let builds = [build],
            pets = chosen ? [chosen] : []
        if (id !== oldId || (chosen && chosen.show_build_guid !== build.guid)) {
            const removed = clearPetShowBindings(
                c.state,
                [oldId, id].filter((guid) => guid !== '0'),
            )
            build.pet_show_info = { ...build.pet_show_info, pet_guid: id }
            if (chosen) chosen.show_build_guid = build.guid
            builds = [...new Set([...removed.builds, build])].filter((row) => home.builds.includes(row))
            pets = [...new Set([...removed.pets, ...(chosen ? [chosen] : [])])]
            c.state.homeRevision = (c.state.homeRevision ?? 0) + 1
        }
        // Both native fields are read by current UI before its empty ACK closes
        // PageShowPetManage. Repeated selection resends, but does not move assets.
        c.pushBefore('CSProtoHomeSync', {
            home_builds: builds.map((row) => ({
                ...row,
                pet_show_info: { ...row.pet_show_info, pet_guid: displayedPetGuid(row) },
            })),
        })
        if (pets.length) c.pushBefore('CSProtoPetInfoSync', { pet_infos: { pets } })
        // Show bindings do not change labor, formation, growth or battle stats.
        // Their explicit PetInfoSync avoids a stats-only petRevision rebuild.
        return {}
    })
}
