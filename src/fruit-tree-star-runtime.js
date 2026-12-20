import { readDraftField } from './dirty-rows.js'
import { initializeFruitTreeStars, refreshFruitTreeStars } from './fruit-tree-stars.js'
import { perennialStarAdapter } from './perennial-crops.js'
import { dnaTreeStarAdapter } from './dna-fruit-trees.js'

const adapterFor = (type) => (type === 2 ? perennialStarAdapter : dnaTreeStarAdapter)
export function refreshPendingFruitTreeStars(tables, state) {
    return refreshFruitTreeStars(tables, state, adapterFor)
}
// Called after the existing lifecycle preparations on login. Do not infer
// past harvests, and never adopt followers or an unrecognized lifecycle.
export function prepareFruitTreeStars(tables, state) {
    const home = state.home
    if (!home) return
    const builds = readDraftField(home, 'builds')
    let next
    for (let index = 0; index < builds.length; index++) {
        const before = builds[index],
            crop = before.crop_info
        if (!crop?.seed_id || (crop.main_build_guid && crop.main_build_guid !== before.guid)) continue
        const seed = tables.find('home_seeds', crop.seed_id),
            marker =
                seed?.harvestType === 2
                    ? home.perennialCrops?.[before.guid]
                    : seed?.harvestType === 3
                      ? home.dnaTrees?.roots[before.guid]
                      : null
        if (marker?.version !== 1 || marker.seed_id !== seed.id || marker.suspended) continue
        const build = { ...before, crop_info: { ...crop } }
        initializeFruitTreeStars(tables, state, build)
        if (build.crop_info.fruit_tree_exp !== crop.fruit_tree_exp) {
            ;(next ??= builds.slice())[index] = build
        }
    }
    if (next) {
        home.builds = next
        state.homeRevision = (state.homeRevision ?? 0) + 1
    }
    refreshFruitTreeStars(tables, state, adapterFor, true)
}
