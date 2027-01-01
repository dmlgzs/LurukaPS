import { markAchievementSource } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure, syncPlayer } from './handlers/common.js'
import { parseRewards, grantRewards } from './rewards.js'
import { spend } from './inventory.js'

const catalogues = new WeakMap(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0,
    object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
    valid = (condition, message) => ensure(condition, message, ErrorCode.GameConfig)

function catalogue(tables) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    const regions = new Map(),
        ids = new Set()
    for (const area of tables.get('explore_oculus_area')) {
        valid(
            positive(area.id) && positive(area.regionid) && !ids.has(area.id) && !regions.has(area.regionid),
            'Invalid Astraxiom region configuration',
        )
        ids.add(area.id)
        // GetAstraxiomItem0601b702 reads the first resource type/id from
        // this misleadingly named reward field. It is the submitted material.
        const tokens = parseRewards(area.reward)
        valid(
            tokens.length === 1 &&
                tokens[0].itemtype === 3 &&
                tokens[0].itemnum === 1 &&
                tables.find('common_item', tokens[0].itemid),
            'Unsupported Astraxiom material configuration',
        )
        regions.set(area.regionid, { id: area.regionid, itemId: tokens[0].itemid, stages: [], total: 0 })
    }
    ids.clear()
    for (const row of tables.get('explore_oculus')) {
        const region = regions.get(row.regionid)
        valid(
            region &&
                positive(row.id) &&
                !ids.has(row.id) &&
                positive(row.lv) &&
                positive(row.oculusnum) &&
                typeof row.reward === 'string',
            'Invalid Astraxiom stage configuration',
        )
        ids.add(row.id)
        region.stages.push(row)
    }
    for (const region of regions.values()) {
        // Pickup items are indexed by map. Only regions with their own
        // explore_oculus rows have a submission track.
        if (!region.stages.length) continue
        region.stages.sort((a, b) => a.lv - b.lv)
        valid(
            region.stages.every((stage, index) => stage.lv === index + 1),
            'Astraxiom stages are not contiguous',
        )
        region.total = region.stages.reduce((sum, stage) => sum + stage.oculusnum, 0)
        valid(positive(region.total), 'Astraxiom material total is invalid')
    }
    catalogues.set(tables, regions)
    return regions
}
function reached(region, count) {
    let total = 0,
        level = 0
    for (const stage of region.stages) {
        total += stage.oculusnum
        if (count < total) break
        level = stage.lv
    }
    return level
}

// PickupAstraxiomAction.PlayRewardFlymsg0602808a constructs exactly one
// material from GetAstraxiomItem; this is separate from altar submission.
export function astraxiomPickupReward(tables, mapId) {
    const region = catalogue(tables).get(mapId)
    ensure(region, 'Astraxiom pickup region is not configured', ErrorCode.GameConfig)
    return { itemtype: 3, itemid: region.itemId, itemnum: 1 }
}
function saved(tables, state) {
    const config = catalogue(tables),
        root = state.astraxiom
    if (root === undefined) return {}
    valid(object(root), 'Saved Astraxiom progress is malformed')
    ensure(root.version === 1, 'Saved Astraxiom progress version is unsupported', ErrorCode.FunctionClosed)
    valid(object(root.regions), 'Saved Astraxiom regions are malformed')
    for (const [key, row] of Object.entries(root.regions)) {
        const region = config.get(Number(key))
        valid(
            region &&
                String(region.id) === key &&
                object(row) &&
                uint(row.submitted_count) &&
                uint(row.claimed_stage) &&
                row.submitted_count <= region.total &&
                row.claimed_stage === reached(region, row.submitted_count),
            'Saved Astraxiom stage receipt is damaged',
        )
    }
    return root.regions
}
export function astraxiomStageLimit(tables, region) {
    return catalogue(tables).get(region)?.stages.length ?? 0
}
export function astraxiomSnapshot(tables, state) {
    const rows = saved(tables, state)
    return {
        areas: [...catalogue(tables).values()]
            .filter((region) => region.stages.length)
            .map((region) => ({
                area_id: region.id,
                submitted_count: rows[region.id]?.submitted_count ?? 0,
                claimed_stage: rows[region.id]?.claimed_stage ?? 0,
            })),
    }
}

export function registerAstraxiom(on) {
    on('OculusSubmit', (c, request) => {
        const region = catalogue(c.tables).get(request.area_id),
            count = request.count
        ensure(region && positive(count), 'Invalid Astraxiom region or quantity', ErrorCode.InvalidArgument)
        ensure(region.stages.length, 'Region has no Astraxiom submission stages', ErrorCode.OculusInvalidStage)
        const entries = saved(c.tables, c.state),
            old = entries[region.id] ?? { submitted_count: 0, claimed_stage: 0 },
            remaining = region.total - old.submitted_count
        ensure(remaining > 0, 'All Astraxiom stages are already claimed', ErrorCode.OculusAlreadyClaimed)
        ensure(count <= remaining, 'Astraxiom submission exceeds the remaining requirement', ErrorCode.InvalidArgument)
        const stacks = c.state.player.sbag_infos.items.filter((item) => item.itemid === region.itemId)
        valid(
            stacks.every((item) => uint(item.itemnum) && (item.deadtime === undefined || uint(item.deadtime))),
            'Saved Astraxiom material stack is malformed',
        )
        const available = stacks
            .filter((item) => !item.deadtime || item.deadtime > c.now)
            .reduce((sum, item) => sum + item.itemnum, 0)
        valid(Number.isSafeInteger(available), 'Saved Astraxiom material quantity is invalid')
        ensure(available >= count, 'Not enough Astraxiom material', ErrorCode.OculusNotEnough)
        const next = { submitted_count: old.submitted_count + count, claimed_stage: 0 }
        next.claimed_stage = reached(region, next.submitted_count)
        const rewards = region.stages
            .filter((stage) => stage.lv > old.claimed_stage && stage.lv <= next.claimed_stage)
            .flatMap((stage) => parseRewards(stage.reward))
        spend(c.state, new Map([[region.itemId, count]]), 0, c.now)
        grantRewards(c.tables, c.state, rewards)
        markAchievementSource(c.state, 'astraxiom-level')
        c.state.astraxiom = { version: 1, regions: { ...entries, [region.id]: next } }
        // The current page builds its own stage reward presentation from the
        // before/after claimed-stage delta. Do not enqueue another reward popup.
        syncPlayer(
            { ...c, push: c.pushBefore },
            {
                basic_info: c.state.player.basic_info,
                attr_infos: c.state.player.attr_infos,
                sbag_infos: c.state.player.sbag_infos,
            },
        )
        return { area: { area_id: region.id, ...next } }
    })
}
