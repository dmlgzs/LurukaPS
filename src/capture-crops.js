import { cropYield } from './crop-buffs.js'
import { homeConstant } from './home-buffs.js'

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

export function restoreCapturedCrops(tables, state, builds, skipped) {
    for (const build of state.home.builds) {
        const field = build.crop_info
        if (!field) continue
        const crop = builds.get(build.guid)?.crop_info
        if (!crop?.seed_id) continue
        const seed = tables.find('home_seeds', crop.seed_id)
        if (
            seed?.harvestType !== 1 ||
            seed.homeItemSize !== '2|2' ||
            crop.follower_build_guids?.length ||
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
