import { ErrorCode } from './error-codes.js'
import { ensure, GameError } from './handlers/common.js'
import { completed } from './production.js'
import { refreshProductionQueues } from './production-claims.js'
import { completeProductionWork } from './production-work.js'
import { ripenPerennialCrop } from './perennial-crops.js'
import { refreshDnaTrees, ripenDnaTree } from './dna-fruit-trees.js'

export const homeWaitKinds = ['hatch', 'production', 'farm']

function finishJob(home, job, now) {
    if (completed(job, now) >= job.count) return false
    if (job.workEpoch !== undefined) completeProductionWork(home.productionWork, job, now)
    else job.start = now - job.count * job.seconds
    return true
}
// One season crops: the sealed harvest is recognised by its start time.
function ripenCrop(state, build, now) {
    const crop = build.crop_info,
        early = crop.state_finish_time + crop.pre_cost_time - now
    ensure(crop.state === 2 && Number.isSafeInteger(early), 'Malformed crop growth clock', ErrorCode.GameConfig)
    if (early <= 0) return false
    const plan = state.home.cropOutcomes?.[build.guid]
    if (plan?.started === crop.state_start_time) plan.started -= early
    crop.state_start_time -= early
    crop.state_finish_time -= early
    return true
}
const ripen = { 1: ripenCrop, 2: ripenPerennialCrop, 3: ripenDnaTree }

// Ends the current waits as if their time had passed: sealed eggs, products and
// harvests stay as they were rolled, and the player still collects them. Crops
// that were never watered have not started growing, so they are only counted.
export function finishHomeWaits(c, kinds = homeWaitKinds) {
    const { state, tables, now } = c,
        result = { hatch: 0, production: 0, farm: 0, dry: 0, skipped: 0 }
    if (!state.home?.builds) return result
    for (const build of state.home.builds)
        for (const job of state.home.productionJobs?.[build.guid] ?? []) {
            const kind = job.kind === 'hatch' ? 'hatch' : 'production'
            if (kinds.includes(kind) && finishJob(state.home, job, now)) result[kind]++
        }
    if (kinds.includes('farm'))
        for (const build of state.home.builds) {
            const crop = build.crop_info
            if (!crop?.seed_id || (crop.main_build_guid && crop.main_build_guid !== build.guid)) continue
            if (crop.state === 1) {
                result.dry++
                continue
            }
            try {
                if (ripen[tables.find('home_seeds', crop.seed_id)?.harvestType]?.(state, build, now)) result.farm++
            } catch (error) {
                if (!(error instanceof GameError)) throw error
                // A tree kept for review keeps its own clock.
                result.skipped++
            }
        }
    const queues = result.hatch + result.production
    if (result.farm) refreshDnaTrees(tables, state, now, true)
    if (queues || result.farm) state.homeRevision = (state.homeRevision || 0) + 1
    if (queues) refreshProductionQueues(c)
    // Quick production pays by itself at the next timer pass.
    if (kinds.includes('production'))
        for (const job of state.simpleProducts ?? []) if (finishJob(state.home, job, now)) result.production++
    return result
}

const names = { hatch: '孵化', production: '生产', farm: '种植' }
export function homeWaitsMessage(result) {
    const done = homeWaitKinds.filter((kind) => result[kind]).map((kind) => `${names[kind]} ${result[kind]} 项`)
    return [
        done.length ? `已立即完成：${done.join('、')}` : '没有正在等待的项目',
        ...(result.dry ? [`${result.dry} 株作物还没浇水，未开始生长`] : []),
        ...(result.skipped ? [`${result.skipped} 株作物的记录异常，未处理`] : []),
    ].join('；')
}
