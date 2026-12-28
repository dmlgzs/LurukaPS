import policy from '../configs/abyss-policy.json' with { type: 'json' }
import { configTime } from './shops.js'
import { activeAbyssRotation } from './abyss-rotation.js'
import { markAchievementSource } from './dirty-rows.js'

const ids = (value) =>
    String(value ?? '')
        .split('|')
        .map(Number)
const positive = (n) => Number.isSafeInteger(n) && n > 0

// LOCAL: use the best *single* rotation, never a sum across periods.
// Restrict old ledgers to their actual calendar membership.
function fullClears(tables, saved, levels) {
    let count = 0
    for (const id of new Set(levels)) {
        const row = saved.levels?.[id]
        if (row?.passed !== true || row.star_num !== 3) continue
        const level = tables.find('abbys_level', id)
        if (level?.mode === 3 && level.star === row.star_num) count++
    }
    return count
}
function winner(tables, saved, levels) {
    for (let i = levels.length - 1; i >= 0; i--) {
        const id = levels[i],
            row = saved.levels?.[id]
        if (row?.passed !== true || row.inherited === true) continue
        const level = tables.find('abbys_level', id)
        if (level?.mode !== 3) continue
        const rooms = ids(level.dungeonId),
            parts = row.challenge_list
        if (
            Array.isArray(parts) &&
            parts.length === rooms.length &&
            rooms.every(
                (room, index) =>
                    parts[index]?.dungeon_id === room &&
                    parts[index].win === true &&
                    Array.isArray(parts[index].heros) &&
                    parts[index].heros.length === 3 &&
                    parts[index].heros.every((slot, i) => slot?.index === i && slot.hero) &&
                    parts[index].heros.some(
                        (slot) =>
                            slot.hero.hero_guid === parts[index].control && /^[1-9]\d*$/.test(slot.hero.hero_guid),
                    ),
            )
        ) {
            return {
                level: id,
                teams: parts.map(({ dungeon_id, control, heros }) => ({
                    dungeon_id,
                    control,
                    heros: heros.map(({ index, hero }) => ({ index, hero: { ...hero } })),
                })),
            }
        }
        // A replay or reset can replace challenge_list after an actual win.
        if (saved.bestWin?.level === id) return saved.bestWin
    }
}

// Preserve a legacy win before overwriting its only proof on a replay.
export function rememberRotationWin(tables, root, season) {
    const saved = root.rotation
    if (!season || saved?.id !== season.id) return
    const levels = ids(season.level)
    root.maxRotation3starCount = Math.max(root.maxRotation3starCount ?? 0, fullClears(tables, saved, levels))
    const best = winner(tables, saved, levels)
    if (best) saved.bestWin = best
}

function unlocked(tables, root) {
    const condition = tables.find('abbys_mode', 3)?.condition
    return (
        typeof condition === 'string' &&
        (!condition ||
            condition.split('|').every((text) => {
                const [kind, id, ...extra] = text.split('#').map(Number)
                const prior = tables.find('abbys_level', id)
                return (
                    kind === 13111 && !extra.length && prior && root.modes?.[prior.mode]?.levels?.[id]?.passed === true
                )
            }))
    )
}

// Pure projection for read-only 11449 and the pre-encode phase of an online
// rotation. Only the write paths install it, inside their existing transaction.
export function rotationCarry(tables, root, current) {
    const old = root?.rotation
    if (!old || !current || old.id === current.id || !unlocked(tables, root)) return
    const schedule = tables.get('abbys_time')
    const prior = schedule.find((s) => s.id === old.id)
    if (!prior || configTime(prior.startTime) >= current.start || configTime(prior.endTime) > current.start) return
    const past = ids(prior.level)
    const peak = Math.max(
        positive(root.maxRotation3starCount) ? root.maxRotation3starCount : 0,
        fullClears(tables, old, past),
    )
    const adjacent = !schedule.some(
        (s) => configTime(s.startTime) > configTime(prior.startTime) && configTime(s.startTime) < current.start,
    )
    const team =
        adjacent && policy.rotationFormation === 'previous-highest-win' ? winner(tables, old, past)?.teams : undefined
    if (!peak && !team && !root.lastRotationHeroes?.length && !root.inheritNotify) return
    const levels = {},
        list = ids(current.level)
    const skip =
        policy.rotationStars === 'best-single-season'
            ? (tables
                  .get('abbys_direct_pass')
                  .filter(
                      (r) =>
                          positive(r.highestLevel) &&
                          r.highestLevel <= peak &&
                          positive(r.skipLevel) &&
                          r.skipLevel <= list.length,
                  )
                  .sort((a, b) => b.highestLevel - a.highestLevel)[0]?.skipLevel ?? 0)
            : 0
    for (const id of list.slice(0, skip)) {
        const level = tables.find('abbys_level', id)
        if (!positive(id) || level?.mode !== 3 || level.star !== 3 || levels[id]) return
        levels[id] = {
            cur_level: id,
            inherited: true,
            passed: true,
            star_num: level.star,
            pass_level_reward_flag: false,
        }
    }
    return {
        rotation: { id: current.id, levels, starClaims: [] },
        maxRotation3starCount: peak,
        inheritNotify: skip > 0,
        lastRotationHeroes: team ? structuredClone(team) : [],
    }
}
export function applyRotationCarry(state, carry) {
    if (!carry) return
    Object.assign(state.abyss, carry)
    markAchievementSource(state, 'abyss-level-stars')
}
export function prepareAbyssRotation(tables, state, now, season) {
    if (!state.abyss?.rotation) return
    applyRotationCarry(state, rotationCarry(tables, state.abyss, season ?? activeAbyssRotation(tables, now)))
}
