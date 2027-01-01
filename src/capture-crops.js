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
        started: crop.state_start_time,
        branch: upgrade ? 'upgrade' : returned ? 'seed' : 'normal',
        golden,
        rewards,
        drop_ids: ids.slice(),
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
        const plan = crop.state === 2 && capturedOutcome(tables, state, build, seed, crop)
        const pre = crop.pre_cost_time ?? 0
        if (
            !plan ||
            !uint(crop.grow_cost_time) ||
            !crop.grow_cost_time ||
            !uint(pre) ||
            crop.state_finish_time !== crop.state_start_time + crop.grow_cost_time ||
            !uint(crop.state_finish_time + pre)
        ) {
            skipped.push(`田地 ${build.guid}（缺少可核对的生长时间或收获结果，保留空田）`)
            continue
        }
        ;(state.home.cropOutcomes ??= {})[build.guid] = plan
        Object.assign(field, base, {
            water_num: field.water_max,
            state_finish_time: crop.state_finish_time,
            grow_cost_time: crop.grow_cost_time,
            pre_cost_time: pre,
            drop_result: { build_guid: build.guid, reward: { rewards: plan.rewards }, drop_ids: plan.drop_ids },
        })
    }
}
