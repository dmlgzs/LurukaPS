import { randomInt } from 'node:crypto'
import policy from '../configs/dynamic-wild-eggs.json' with { type: 'json' }
import lockPolicy from '../configs/world-refresh-lock-policy.json' with { type: 'json' }
import { holdRefresh } from './world-refresh-hold.js'
import { selectedWorldDifficulty } from './world-difficulty-catalogue.js'
import { putWorld, removeWorld, worldView } from './world-object-draft.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const models = new WeakMap()
function catalogue(tables) {
    let modelsByMap = models.get(tables)
    if (!modelsByMap) {
        modelsByMap = new Map()
        const positions = tables.get('world_reborn_pos')
        for (const group of tables.get('world_reborn_group')) {
            if (group.type !== 2 || group.appearCond) continue
            const [kind, days, hour] = group.rebornCycle.split('|').map(Number)
            const points = positions.filter((p) => p.groupId === group.id),
                scene = points[0]?.sceneId
            if (
                kind !== 3 ||
                !Number.isInteger(days) ||
                days <= 0 ||
                !(hour >= 0 && hour < 24) ||
                !scene ||
                !points.every((p) => p.sceneId === scene) ||
                group.rebornQuantity <= 0 ||
                group.rebornQuantity > points.length
            ) {
                console.warn('[wild-eggs] unsupported rotation', group.id)
                continue
            }
            if (!modelsByMap.has(scene)) modelsByMap.set(scene, [])
            modelsByMap.get(scene).push({
                id: group.id,
                points,
                quantity: group.rebornQuantity,
                period: days * 86400,
                anchor: Date.parse(policy.cycleAnchor) / 1000 + hour * 3600,
            })
        }
        models.set(tables, modelsByMap)
    }
    return modelsByMap
}
export function eggRoundDue(tables, map, calendar, now) {
    return (
        catalogue(tables)
            .get(map)
            ?.some((group) => !(calendar?.eggRounds?.[group.id] > now)) ?? false
    )
}
// Only maps the player has visited or requested have a live round.
export function rotateKnownEggRounds(tables, state, now, calendar, updates, locks) {
    for (const [map, groups] of catalogue(tables)) {
        if (groups.some((group) => calendar.eggRounds[group.id] <= now))
            calendar = rotateWildEggs(tables, state, now, calendar, map, updates, randomInt, locks)
    }
    return calendar
}

function rollSource(tables, point, level, rng) {
    const rule = point.worldDiffRule
        .split('|')
        .map((token) => token.split('#').map(Number))
        .find(([difficulty]) => difficulty === level)
    const action = rule && tables.find('world_reborn_action', rule[1])
    ensure(action?.actionList, 'Missing wild egg difficulty rule', ErrorCode.GameConfig)
    const pairs = action.actionList.split('|').map((token) => token.split('#').map(Number))
    let roll = rng(pairs.reduce((sum, [weight]) => sum + weight, 0))
    for (const [weight, id] of pairs)
        if ((roll -= weight) < 0) {
            ensure(tables.find('world_spawner', id)?.objectType === 31, 'Invalid wild egg source', ErrorCode.GameConfig)
            return id
        }
    ensure(false, 'Invalid wild egg distribution', ErrorCode.GameConfig)
}

function placeEggs(tables, state, { map, group, points, count, next, nextId, updates, rng }) {
    const level = selectedWorldDifficulty(tables, state, map),
        used = new Set(Object.values(worldView(state) ?? {}).map((o) => o.obj_id))
    for (let i = 0; i < count; i++) {
        const idx = i + rng(points.length - i),
            point = points[idx]
        points[idx] = points[i]
        const spawner_id = rollSource(tables, point, level, rng)
        const [x, y, z] = point.position.split('|').map((v) => Math.round(Number(v) * 100))
        while (used.has(nextId)) nextId++
        ensure(
            nextId <= 99999999 && [x, y, z].every(Number.isSafeInteger),
            'Invalid dynamic egg identity or position',
            ErrorCode.GameConfig,
        )
        const obj = {
            obj_id: nextId++,
            active: true,
            complete: false,
            next_time: next,
            across_day: true,
            pos: { x, y, z },
            expand_data: {
                dynamic_obj: {
                    refresh_pos_id: point.id,
                    spawner_id,
                    expand_id: 0,
                    source_type: 3,
                    refresh_id: group.id,
                },
            },
        }
        putWorld(state, map + ':' + obj.obj_id, obj)
        updates.push({ map_id: map, obj })
    }
    return nextId
}
// The egg that outlived its round leaves now, unless it was collected, and one
// egg of the running round takes its place at a free point.
export function replaceEgg(tables, state, calendar, map, id, groupId, updates, rng = randomInt) {
    const group = catalogue(tables)
            .get(map)
            ?.find((row) => row.id === groupId),
        next = calendar?.eggRounds?.[groupId]
    if (!group || !next) return calendar
    const key = map + ':' + id,
        old = worldView(state)?.[key]
    if (old?.active && !old.complete) {
        removeWorld(state, key)
        updates.push({ map_id: map, obj: { ...old, active: false } })
    }
    const taken = new Set(Object.values(worldView(state) ?? {}).map((o) => o.expand_data?.dynamic_obj?.refresh_pos_id)),
        points = group.points.filter((point) => !taken.has(point.id))
    if (!points.length) return calendar
    const nextId = calendar.eggNextId ?? policy.nextId
    return {
        ...calendar,
        eggNextId: placeEggs(tables, state, { map, group, points, count: 1, next, nextId, updates, rng }),
    }
}

// Old IDs never identify a new egg, even if the same position was selected.
export function rotateWildEggs(tables, state, now, calendar, map, updates = [], rng = randomInt, locks) {
    if (!map || state.sharedTeamRun) return calendar
    let nextId = calendar.eggNextId ?? policy.nextId
    for (const group of catalogue(tables).get(map) ?? []) {
        if (calendar.eggRounds?.[group.id] > now) continue
        const prefix = map + ':',
            records = worldView(state) ?? {}
        const old = Object.entries(records).filter(
            ([key, obj]) => key.startsWith(prefix) && obj.expand_data?.dynamic_obj?.refresh_id === group.id,
        )
        const existing = old.reduce((at, [, obj]) => Math.max(at, obj.next_time ?? 0), 0)
        const next =
            existing > now
                ? existing
                : group.anchor + (Math.floor((now - group.anchor) / group.period) + 1) * group.period
        if (existing <= now) {
            const points = new Set(group.points)
            let count = group.quantity
            for (const [key, obj] of old) {
                if (lockPolicy.holdEggs && obj.active && !obj.complete && holdRefresh(locks, obj.obj_id, group.id)) {
                    points.delete(group.points.find((point) => point.id === obj.expand_data.dynamic_obj.refresh_pos_id))
                    count--
                    continue
                }
                removeWorld(state, key)
                if (obj.active) updates.push({ map_id: map, obj: { ...obj, active: false } })
            }
            nextId = placeEggs(tables, state, { map, group, points: [...points], count, next, nextId, updates, rng })
        }
        calendar = { ...calendar, eggNextId: nextId, eggRounds: { ...calendar.eggRounds, [group.id]: next } }
    }
    return calendar
}
