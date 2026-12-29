import { readDraftField } from './dirty-rows.js'
import { improvesSoloTime, validInstanceUint64 } from './solo-dungeon-history.js'
import { storyInstanceDungeons } from './story-campaign.js'

// 9001 is a display cache. It cannot prove that a task was finished,
// that a course can pay again or that auto-battle is available.
const catalogues = new WeakMap()
function instanceTasks(tables) {
    let map = catalogues.get(tables)
    if (!map) {
        map = new Map()
        for (const id of storyInstanceDungeons(tables)) if (tables.find('dungeon', id)) map.set(id, 0)
        for (const row of tables.get('train_task')) {
            if ([1, 2].includes(row.groupType) && tables.find('dungeon', row.dungeonId)?.dungeonType === 100)
                map.set(row.dungeonId, row.taskid)
        }
        catalogues.set(tables, map)
    }
    return map
}

const instance = (ins_id, success_time) => ({
    ins_id,
    ins_star: 0,
    success_time,
    score: '0',
    auto_afk_unlocked: false,
    first_reward: false,
})
export function importStoryInstances(tables, state, instances) {
    const completed = new Set(state.teachingRecords)
    const times = {}
    for (const [id, task] of instanceTasks(tables)) {
        const row = instances[id]
        if (
            !row ||
            row.ins_id !== id ||
            row.ins_star ||
            row.auto_afk_unlocked ||
            row.first_reward ||
            (row.score ?? '0') !== '0'
        )
            continue
        if (task && !completed.has(task)) continue
        const seconds = row.success_time ?? '0'
        if (validInstanceUint64(seconds) && (task || seconds === '0')) times[id] = seconds
    }
    if (Object.keys(times).length) state.storyInstanceSeconds = times
}

export function appendStoryInstances(tables, state, snapshot) {
    const times = state.storyInstanceSeconds
    if (!times) return
    const mapping = instanceTasks(tables)
    for (const [key, value] of Object.entries(times)) {
        const id = Number(key),
            task = mapping.get(id)
        if (task === undefined || !validInstanceUint64(value)) continue
        if (task ? state.teachingRecords?.includes(task) : value === '0') snapshot.infos.push(instance(id, value))
    }
}

export function syncStoryInstance(c, run) {
    if (!run || run.status !== 3 || c.state.sharedTeamRun) return
    const id = run.dungeon_id
    if (instanceTasks(c.tables).get(id) !== (run.teaching_id ?? 0)) return
    // 905 and 10082 have no battle epoch. For teaching use the existing
    // paused 9505 timeline, including all rooms and stopping at victory.
    const elapsed = run.teaching_id ? (run.clock_end_time ?? run.end_time) - run.start_time : 0
    if (!Number.isSafeInteger(elapsed) || elapsed < 0) return
    const times = readDraftField(c.state, 'storyInstanceSeconds')
    const previous = times?.[id]
    if (validInstanceUint64(previous) && !improvesSoloTime(0, elapsed, 0, BigInt(previous))) return
    const seconds = String(elapsed)
    c.state.storyInstanceSeconds = { ...times, [id]: seconds }
    c.pushBefore('CSProtoInstanceInfoSync', { infos: [instance(id, seconds)] })
}
