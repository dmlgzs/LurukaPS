import { AdminMailError } from './admin-mail.js'
import { crisisDefinition, crisisDungeonSnapshot, setCrisisRecord } from './crisis-dungeons.js'
import { withCrisisOpenings } from './crisis-surprise.js'
import { markAchievementSource } from './dirty-rows.js'
import { entrustInfoSnapshot, entrustInstanceSnapshot, normalizeEntrustInstanceState } from './entrust.js'
import { GameError } from './handlers/common.js'
import { materialClearRevision } from './material-clear-progress.js'
import { materialCampaignSnapshot, materialDungeonSnapshot } from './material-dungeons.js'
import { chestsFor } from './stamina-chest-rules.js'
import { weeklyDungeonSnapshot } from './weekly-dungeons.js'

const UNCLEARED = -1 // A clear may still have earned no star.
const KEEP = -2
const field = (id) => 'stage' + id
const option = (id, name) => ({ id, name, enabled: true })
const levels = [
    option(UNCLEARED, '未通关'),
    option(0, '通关 · 0 星'),
    ...[1, 2, 3].map((stars) => option(stars, `通关 · ${stars} 星`)),
]
const count = (mask) => (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1)
function check(ok, message, status) {
    if (!ok) throw new AdminMailError(message, status)
}
// Each star is one condition of the stage. Keep the ones already met, as far
// as the wanted number of stars allows.
function starMask(old, stars) {
    let mask = old
    for (let bit = 0; count(mask) < stars; bit++) mask |= 1 << bit
    for (let bit = 2; count(mask) > stars; bit--) mask &= ~(1 << bit)
    return mask
}
// A best time belongs to the stars it was made with.
function keptTimes(old, stars) {
    const { bestSoloTime, ...rest } = old ?? {}
    return bestSoloTime?.stars <= stars ? { ...rest, bestSoloTime } : rest
}

// Clears and stars of the four stage lists in the commission menu.
export class AdminDungeons {
    constructor(gm) {
        this.game = gm.game
        this.tables = gm.game.tables
        this.lists = {
            entrust: {
                name: '主线委托',
                stages: () => {
                    const chapters = new Map(
                        this.tables.get('dungeon_entrust_group').map((row) => [row.id, `${row.chpname} ${row.name}`]),
                    )
                    return this.tables.get('dungeon_entrust').map((row) => ({
                        row,
                        label: `${row.subName} ${row.name}`,
                        group: chapters.get(row.groupId) ?? `章节 ${row.groupId}`,
                    }))
                },
                stars: (state, id) => state.entrust?.records?.[id]?.entrust_star,
                set: (...args) => this.setEntrust(...args),
            },
            material: {
                name: '日常委托',
                stages: () =>
                    this.tables.get('dungeon_material').map((row) => ({
                        row,
                        label: `难度 ${row.diff}`,
                        group: row.name,
                    })),
                stars: (state, id) => {
                    const record = state.materialDungeonRecords?.[id]
                    return record?.success_count ? count(record.material_star) : undefined
                },
                set: (...args) => this.setMaterial(...args),
            },
            weekly: {
                name: '往厄残影',
                stages: () =>
                    this.tables.get('dungeon_weekly').map((row) => ({
                        row,
                        label: `难度 ${row.difficulty}`,
                        group: row.name,
                    })),
                stars: (state, id) => {
                    const record = state.weeklyDungeonRecords?.[id]
                    return record && count(record.star)
                },
                set: (...args) => this.setWeekly(...args),
            },
            crisis: {
                name: '危机讨伐',
                stages: () =>
                    this.tables
                        .get('dungeon_crisiscrusade')
                        .filter(({ id }) => this.supportedCrisis(id))
                        .map((row) => ({ row, label: row.name.trim(), group: `难度 ${row.difficulty}` })),
                stars: (state, id) => {
                    const record = state.crisisDungeons?.records?.[id]
                    return record && count(record.achieved_mask)
                },
                set: (state, row, stars, now) =>
                    setCrisisRecord(
                        this.tables,
                        state,
                        row.id,
                        stars === undefined ? undefined : (old) => starMask(old, stars),
                        now,
                    ),
            },
        }
    }
    // Login refuses records of a stage whose rewards the server cannot settle.
    supportedCrisis(id) {
        try {
            return !!crisisDefinition(this.tables, id)
        } catch (error) {
            if (!(error instanceof GameError)) throw error
            return false
        }
    }
    rows() {
        return Object.entries(this.lists).map(([id, { name }]) => ({ id, name }))
    }
    stages(id) {
        this.catalogue ??= {}
        return (this.catalogue[id] ??= this.lists[id].stages().sort((a, b) => a.row.id - b.row.id))
    }
    values(state, { id }) {
        const { stars } = this.lists[id]
        return Object.fromEntries(this.stages(id).map(({ row }) => [field(row.id), stars(state, row.id) ?? UNCLEARED]))
    }
    brief(state, row, values = Object.values(this.values(state, row))) {
        const cleared = values.filter((stars) => stars !== UNCLEARED)
        return {
            key: row.id,
            configId: row.id,
            name: row.name,
            detail: `已通关 ${cleared.length}/${values.length} · ${cleared.reduce((sum, stars) => sum + stars, 0)}/${values.length * 3} 星`,
        }
    }
    detail(state, row) {
        const values = this.values(state, row)
        return {
            ...this.brief(state, row, Object.values(values)),
            values: { all: KEEP, ...values },
            fields: [
                {
                    key: 'all',
                    label: '全部关卡（单独改过的除外）',
                    type: 'select',
                    options: [option(KEEP, '逐关设置'), ...levels.map(({ id, name }) => option(id, `全部${name}`))],
                },
                ...this.stages(row.id).map(({ row: stage, label, group }) => ({
                    key: field(stage.id),
                    label,
                    type: 'select',
                    options: levels,
                    group,
                })),
            ],
            canEdit: true,
            deleteReason: Object.values(values).some((stars) => stars !== UNCLEARED) ? '' : '当前没有通关记录',
            deleteLabel: '清除全部通关记录',
            onlineDelete: true,
            note:
                '改成通关或加星不发放奖励，这些星级奖励以后重打也不会再有；改回未通关或减星后，重打达成时会再次获得。' +
                (row.id === 'entrust' ? '首次通关的免费宝箱不受影响，没领过的重打时仍可领取。' : '') +
                '关卡能否进入仍看玩家等级和前置关卡。',
        }
    }
    // `changes` null clears every record of the list.
    apply(state, row, changes, context) {
        check(!state.entrust?.run, '玩家还在副本里，请先让玩家登录并离开副本', 409)
        const now = context?.now ?? this.game.clock(),
            before = this.values(state, row),
            { all = KEEP, ...single } = changes ?? { all: UNCLEARED },
            valid = (value) => levels.some(({ id }) => id === value)
        check(
            (all === KEEP || valid(all)) &&
                Object.entries(single).every(([key, value]) => Object.hasOwn(before, key) && valid(value)),
            '关卡或星级无效',
        )
        const changed = this.stages(row.id).flatMap((stage) => {
            const key = field(stage.row.id),
                next = single[key] ?? (all === KEEP ? before[key] : all)
            return next === before[key] ? [] : [{ ...stage, old: before[key], next }]
        })
        check(changed.length, changes ? '没有修改副本进度' : '当前没有通关记录', changes ? 400 : 409)
        for (const { row: stage, next } of changed)
            this.lists[row.id].set(state, stage, next === UNCLEARED ? undefined : next, now)
        if (context) this.publish(context, row.id, changed)
        const text = (value) => levels.find(({ id }) => id === value).name.replace('通关 · ', '')
        // Whole groups changed alike take one line.
        const lines = new Map()
        for (const { group, label, old, next } of changed) {
            const line = `${text(old)} → ${text(next)}`,
                key = `${group}|${line}`
            lines.set(key, { group, line, labels: [...(lines.get(key)?.labels ?? []), label] })
        }
        return [
            ['副本', `${row.name} · 修改 ${changed.length} 关`],
            ...[...lines.values()].map(({ group, line, labels }) => [`${group} · ${labels.join('、')}`, line]),
        ]
    }
    setEntrust(state, row, stars, now) {
        normalizeEntrustInstanceState(state)
        const { [row.id]: old, ...records } = state.entrust.records
        if (stars !== undefined) {
            const mask = old?.entrust_start_bit ?? starMask(0, old?.entrust_star ?? 0)
            records[row.id] = {
                ...old,
                entrust_id: row.id,
                entrust_star: stars,
                success_time: String(old?.success_time ?? now),
                group_id: row.groupId,
                difficulty_id: 0,
                entrust_start_bit: starMask(mask, stars),
                first_reward_claimed: old ? (old.first_reward_claimed ?? true) : false,
            }
        }
        markAchievementSource(state, 'entrust-stars')
        state.entrust = { ...state.entrust, records }
    }
    setMaterial(state, row, stars, now) {
        const { [row.id]: old, ...records } = state.materialDungeonRecords ?? {}
        if (stars !== undefined)
            records[row.id] = {
                ...keptTimes(old, stars),
                material_id: row.id,
                material_star: starMask(old?.material_star ?? 0, stars),
                success_time: String(old?.success_time ?? now),
                difficulty_id: row.diff,
                success_count: old?.success_count || 1,
            }
        const revision = materialClearRevision(state) + 1
        markAchievementSource(state, 'material-clears')
        state.materialDungeonRecords = records
        state.materialClearRevision = revision
    }
    setWeekly(state, row, stars, now) {
        const { [row.id]: old, ...records } = state.weeklyDungeonRecords ?? {}
        if (stars !== undefined) {
            const [chest] = chestsFor(this.tables, 4, row.dungeonId)
            records[row.id] = {
                ...keptTimes(old, stars),
                weekly_id: row.id,
                dungeon_id: row.dungeonId,
                map_id: old?.map_id ?? chest.worldmapcityid,
                star: starMask(old?.star ?? 0, stars),
                success_count: old?.success_count ?? 1,
                success_time: String(old?.success_time ?? now),
                clearance_time: old?.clearance_time ?? '0',
            }
        }
        markAchievementSource(state, 'weekly-clears')
        state.weeklyDungeonRecords = records
    }
    publish(context, id, changed) {
        const { state, tables, now } = context
        if (id === 'entrust') {
            context.pushBefore('CSProtoEntrustInfoSync', entrustInfoSnapshot(state))
            context.pushBefore('CSProtoInstanceInfoSync', entrustInstanceSnapshot(tables, state))
            return
        }
        const touched = new Set(changed.map(({ row }) => row.dungeonId))
        const camp = [
            ...materialCampaignSnapshot(tables, state),
            ...weeklyDungeonSnapshot(tables, state),
            ...withCrisisOpenings(tables, state, crisisDungeonSnapshot(tables, state).camp, now),
        ].filter((row) => touched.has(row.dungeon_id))
        for (const row of camp) touched.delete(row.dungeon_id)
        // The client keeps rows it is not told about, so a removed one is sent empty.
        for (const dungeon_id of touched) camp.push({ dungeon_id, status: 0, star: 0, score: 0, clearance_time: '0' })
        if (id === 'material') context.pushBefore('SCProtoDungeonMaterialInfoSync', materialDungeonSnapshot(state))
        context.pushBefore('CSProtoMultiCampaignInfoSync', { camp })
    }
}
