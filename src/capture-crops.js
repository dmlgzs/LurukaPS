import { cropYield } from './crop-buffs.js'
import { homeConstant } from './home-buffs.js'
import { perennialDefinition } from './perennial-crops.js'
import { GameError } from './handlers/common.js'
import { cropFootprint } from './crop-footprint.js'
import { restoreDnaTreeCycle } from './dna-fruit-trees.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

// An annual harvest has one visible product, optionally a returned seed,
// and a separate XP row. Preserve the actual amounts, never roll to fill gaps.
function capturedOutcome(tables, state, build, seed, crop) {
    const result = crop.drop_result,
        ids = result?.drop_ids,
        items = result?.reward?.rewards
    if (
        result?.build_guid !== build.guid ||
        !Array.isArray(ids) ||
        ![1, 2].includes(ids.length) ||
        !ids.every((id) => uint(id) && id > 0)
    )
        return
    const [product, returned] = ids
    const golden = product === Number(seed.harvestSurprise)
    const upgrade = returned !== undefined && returned === Number(seed.homeDropNextSeedId)
    if (returned !== undefined && !upgrade && returned !== Number(seed.homeDropSeedId)) return
    if (!golden && product !== Number(upgrade ? seed.harvestUpgrade : seed.homeDropId)) return
    const xp = golden ? seed.harvestSurprise_exp : seed.homeDropId_exp
    const drops = xp ? [...ids, xp] : ids
    if (!Array.isArray(items) || items.length !== drops.length) return
    const rewards = []
    for (const id of drops) {
        const drop = tables.find('home_drop', id)
        if (!drop || drop.minValue !== drop.maxValue) return
        const itemtype = drop.itemType,
            itemid = Number(drop.itemId)
        const item = items.find((row) => row.itemtype === itemtype && row.itemid === itemid)
        if (!item || !uint(item.itemnum) || !item.itemnum || item.deadtime) return
        if (itemtype === 3 ? !tables.find('common_item', itemid) : itemtype !== 10 || itemid !== 1003) return
        const base = drop.minValue
        if (item.itemnum !== base) {
            if (id !== product) return
            const fertile =
                build.crop_info.field_type === 3
                    ? Math.floor((base * homeConstant(tables, 'HOME_FIELD_BUFF_FERTILE_HARVESTNUM', 0)) / 10000)
                    : 0
            const { extraChance, extraCount } = cropYield(tables, state, seed)
            const extra = extraChance > 0 ? extraCount : 0
            if (![fertile, extra, extra + fertile].includes(item.itemnum - base)) return
        }
        rewards.push({ itemtype, itemid, itemnum: item.itemnum })
    }
    return {
        version: 1,
        seed_id: seed.id,
        branch: upgrade ? 'upgrade' : returned ? 'seed' : 'normal',
        golden,
        rewards,
        drop_ids: ids.slice(),
    }
}

// Invert cropStagePresentation. State 3 already ends at harvest; the
// internal growth clock ends one pre-harvest interval earlier.
function growthClock(crop) {
    const {
        state,
        state_start_time: start,
        state_finish_time: finish,
        grow_cost_time: grow,
        pre_cost_time: pre = 0,
    } = crop
    if (!uint(grow) || !grow || !uint(pre) || !uint(finish)) return
    if (state === 2) {
        if (finish !== start + grow || !uint(finish + pre)) return
    } else if (state === 3) {
        if (!pre || finish !== start + pre || start <= grow) return
    } else return
    const grown = state === 3 ? start : finish
    return {
        state: 2,
        state_start_time: grown - grow,
        state_finish_time: grown,
        grow_cost_time: grow,
        pre_cost_time: pre,
    }
}

// Keep only the current fruit batch. The capture has no historical cycle
// counter, surprise reservation or worker assignment to carry forward.
function restoreTree(tables, state, build, seed, crop, base) {
    const { definition, drops, water } = perennialDefinition(tables, seed)
    const field = build.crop_info
    const exp = crop.fruit_tree_exp ?? 0
    if (!uint(exp)) return false
    const marker = { version: 1, seed_id: seed.id, cycle: 0, water_reset_at: 0 }
    if (crop.state === 1 && !crop.state_finish_time && !crop.drop_result) {
        Object.assign(field, base, {
            fruit_tree_exp: exp,
            state_finish_time: 0,
            grow_cost_time: 0,
            pre_cost_time: 0,
            fruit_grow_water_num: 0,
            fruit_grow_finish_water_time: 0,
        })
    } else {
        const {
            state: stage,
            state_start_time: started,
            state_finish_time: finish,
            pre_cost_time: pre,
            grow_cost_time: grow = 0,
            fruit_grow_water_num: amount = 0,
            fruit_grow_finish_water_time: last = 0,
            drop_result: result,
        } = crop
        if (
            ![2, 3].includes(stage) ||
            !uint(pre) ||
            !pre ||
            !uint(grow) ||
            !uint(finish) ||
            !uint(amount) ||
            amount > water[1] ||
            !uint(last) ||
            (amount && !last)
        )
            return false
        const growing = stage === 2
        const ready = growing ? finish + pre : finish
        if (!uint(ready) || (growing && !grow) || finish !== started + (growing ? grow : pre) || last > ready)
            return false
        const ids = result?.drop_ids,
            items = result?.reward?.rewards
        if (
            result?.build_guid !== build.guid ||
            !ids?.length ||
            ids.length !== items?.length ||
            new Set(ids).size !== ids.length
        )
            return false
        if (seed.dropType === 1 ? ids.length !== 1 : drops.some((row) => row.rate === 10000 && !ids.includes(row.id)))
            return false
        const rewards = []
        const { extraChance, extraCount } = cropYield(tables, state, seed)
        for (const id of ids) {
            const drop = drops.find((row) => row.id === id)
            if (!drop?.rate) return false
            const itemid = Number(drop.itemId)
            const item = items.find((row) => row.itemtype === drop.itemType && row.itemid === itemid)
            if (!item || item.deadtime || !uint(item.itemnum) || !item.itemnum) return false
            const inRange = (n) => n >= drop.minValue && n <= drop.maxValue
            if (!inRange(item.itemnum) && !(extraChance > 0 && inRange(item.itemnum - extraCount))) return false
            rewards.push({ itemtype: drop.itemType, itemid, itemnum: item.itemnum })
        }
        marker.cycle = 1
        const plan = {
            version: 1,
            kind: 'ordinary-perennial',
            seed_id: seed.id,
            cycle: marker.cycle,
            started,
            ready,
            grow: growing ? grow : 0,
            pre,
            definition,
            rewards,
            drop_ids: ids.slice(),
        }
        ;(state.home.cropOutcomes ??= {})[build.guid] = plan
        Object.assign(field, base, {
            fruit_tree_exp: exp,
            water_num: field.water_max,
            state_finish_time: finish,
            grow_cost_time: plan.grow,
            pre_cost_time: pre,
            fruit_grow_water_num: amount,
            fruit_grow_finish_water_time: last,
            drop_result: { build_guid: build.guid, reward: { rewards }, drop_ids: plan.drop_ids },
        })
    }
    ;(state.home.perennialCrops ??= {})[build.guid] = marker
    return true
}

function restoreLinkedTree(tables, state, builds, build, seed, source, base, at) {
    if (source.main_build_guid !== build.guid || !uint(source.fruit_tree_exp ?? 0) || source.drop_result) return false
    const fields = cropFootprint(state.home, build, seed, source.follower_build_guids, new Set())
    const followers = fields.slice(1)
    for (const cell of followers) {
        const link = builds.get(cell.guid)?.crop_info
        if (link?.main_build_guid !== build.guid || link.seed_id || link.follower_build_guids?.length) return false
    }
    const crop = {
        ...build.crop_info,
        ...base,
        main_build_guid: build.guid,
        follower_build_guids: followers.map((b) => b.guid),
        state_finish_time: source.state_finish_time ?? 0,
        grow_cost_time: source.grow_cost_time ?? 0,
        pre_cost_time: source.pre_cost_time ?? 0,
        fruit_tree_exp: source.fruit_tree_exp ?? 0,
        fruit_grow_water_num: source.fruit_grow_water_num ?? 0,
        fruit_grow_finish_water_time: source.fruit_grow_finish_water_time ?? 0,
        fruit_grow_start_water_time: source.fruit_grow_start_water_time ?? 0,
    }
    if (crop.fruit_grow_water_num) crop.water_num = crop.water_max
    const result = source.dna_fruit_drop_result
    if (result) {
        const rewards = result.reward?.rewards
        if (result.build_guid !== build.guid || rewards?.length !== 1 || rewards[0].deadtime) return false
        const { itemtype, itemid, itemnum } = rewards[0]
        crop.dna_fruit_drop_result = {
            build_guid: build.guid,
            reward: { rewards: [{ itemtype, itemid, itemnum }] },
            drop_ids: result.drop_ids,
        }
    }
    if (!restoreDnaTreeCycle(tables, state, build, crop, at)) return false
    build.crop_info = crop
    for (const cell of followers) cell.crop_info.main_build_guid = build.guid
    return true
}

export function restoreCapturedCrops(tables, state, builds, skipped, at) {
    for (const build of state.home.builds) {
        const field = build.crop_info
        if (!field) continue
        const crop = builds.get(build.guid)?.crop_info
        if (!crop?.seed_id) continue
        const seed = tables.find('home_seeds', crop.seed_id)
        if (
            ![1, 2, 3].includes(seed?.harvestType) ||
            (seed.harvestType !== 3 && (seed.homeItemSize !== '2|2' || crop.follower_build_guids?.length)) ||
            (crop.main_build_guid && crop.main_build_guid !== build.guid) ||
            tables.find('home_fieldtype', field.field_type)?.homeBuildingId !== build.build_id ||
            !seed.fieldType.split('|').map(Number).includes(field.field_type) ||
            !uint(crop.state_start_time) ||
            !crop.state_start_time
        ) {
            skipped.push(`田地 ${build.guid}（作物类型、占地或时间无法恢复）`)
            continue
        }
        const base = {
            seed_id: seed.id,
            state: crop.state,
            state_start_time: crop.state_start_time,
            water_pet: '0',
            is_player_water: false,
        }
        if (seed.harvestType !== 1) {
            try {
                if (
                    seed.harvestType === 3
                        ? restoreLinkedTree(tables, state, builds, build, seed, crop, base, at)
                        : restoreTree(tables, state, build, seed, crop, base)
                )
                    continue
            } catch (error) {
                if (!(error instanceof GameError)) throw error
            }
            skipped.push(`田地 ${build.guid}（果树占地、轮次、浇水或产物无法核对，保留空田）`)
            continue
        }
        if (crop.state === 1 && !crop.state_finish_time && !crop.drop_result) {
            Object.assign(field, base, { grow_cost_time: 0, pre_cost_time: 0, state_finish_time: 0 })
            continue
        }
        const clock = growthClock(crop)
        const plan = clock && capturedOutcome(tables, state, build, seed, crop)
        if (!plan) {
            skipped.push(`田地 ${build.guid}（缺少可核对的生长时间或收获结果，保留空田）`)
            continue
        }
        ;(state.home.cropOutcomes ??= {})[build.guid] = { ...plan, started: clock.state_start_time }
        Object.assign(field, base, clock, {
            water_num: field.water_max,
            drop_result: { build_guid: build.guid, reward: { rewards: plan.rewards }, drop_ids: plan.drop_ids },
        })
    }
}
