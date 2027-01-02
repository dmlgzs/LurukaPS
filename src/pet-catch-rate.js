import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { selectedWorldDifficulty } from './world-difficulty-catalogue.js'
import { activeHeroFoodElements } from './hero-food.js'
import { explorationBonus } from './exploration-bonus.js'

const models = new WeakMap(),
    pities = new WeakMap(),
    f = Math.fround
const valid = (v, message) => ensure(v, message, ErrorCode.GameConfig)
const integer = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0x7fffffff
// Avoid a double-rounding through Number for a valid int64 currency balance.
function floatInteger(n) {
    if (n <= 0xffffffn) return Number(n)
    const shift = BigInt(n.toString(2).length - 24),
        half = 1n << (shift - 1n)
    let leading = n >> shift
    const remainder = n - (leading << shift)
    if (remainder > half || (remainder === half && leading & 1n)) leading++
    return Number(leading) * 2 ** Number(shift)
}
const vector = (raw, separator = '|') => {
    const p = String(raw).split(separator).map(Number)
    valid(p.length === 3 && p.every(Number.isFinite), 'Malformed catch area coordinates')
    return { x: f(p[0]), y: f(p[1]), z: f(p[2]) }
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const constants = new Map(tables.get('game').map((r) => [r.title, r]))
    const int = (key) => {
        const row = constants.get(key),
            n = Number(row?.value)
        valid(row?.type === 'int' && integer(n), 'Malformed catch constant: ' + key)
        return n
    }
    const missing = new Set()
    const areaRows = new Map(tables.get('world_area').map((r) => [r.id, r])),
        areas = new Map(),
        bonuses = new Map()
    for (const row of tables.get('pet_catchitem_world')) {
        const key = `${row.type}:${row.worldDifficultyPlus}`
        valid(!bonuses.has(key), 'Ambiguous catch world bonus')
        const entries = []
        for (const part of String(row.areaPlus).split('|').filter(Boolean)) {
            const pair = part.split('#').map(Number),
                area = areaRows.get(pair[0])
            valid(pair.length === 2 && pair.every(integer), 'Malformed catch world area bonus')
            // GetWorldLevelCatchBonus 06012771 compares the area's scene and
            // shape with the player, so one without a row never matches.
            if (!area) {
                missing.add(pair[0])
                continue
            }
            if (!areas.has(area.id)) {
                const vertices = String(area.vertices)
                        .split('|')
                        .map((p) => vector(p, '#')),
                    pos = vector(area.areaPos)
                valid(
                    vertices.length >= 3 && Number.isFinite(area.height) && area.height > 0,
                    'Malformed catch area shape',
                )
                const xs = vertices.map((p) => p.x),
                    zs = vertices.map((p) => p.z)
                areas.set(area.id, {
                    pos,
                    vertices,
                    mapId: area.sceneId,
                    height: f(area.height),
                    size: f(f(Math.max(...xs) - Math.min(...xs)) * f(Math.max(...zs) - Math.min(...zs))),
                })
            }
            entries.push({ area: areas.get(area.id), amount: pair[1] })
        }
        bonuses.set(key, entries)
    }
    if (missing.size)
        console.warn('[pet-catch] ' + JSON.stringify({ reason: 'bonus-area-missing', areas: [...missing] }))
    const survey = new Map(),
        levelFallback = new Map()
    for (const row of tables.get('iconography_level')) {
        if (!survey.has(`${row.petid}:${row.iconographyLevel}`))
            survey.set(`${row.petid}:${row.iconographyLevel}`, row.surveycoefficient)
        levelFallback.set(row.id, row.surveycoefficient)
    }
    const foodIds = String(constants.get('STAR_LINK_UI_QUICK_USE_MEAL_LUCKY')?.value ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    const lucky = new Set(
        foodIds.map((id) => {
            const food = tables.find('food', id),
                buff = food && tables.find('world_buff', food.buffId)
            valid(buff && integer(buff.buffElementId) && buff.buffElementId > 0, 'Missing lucky food element')
            return buff.buffElementId
        }),
    )
    const value = {
        boundary: f(int('PETCATCH_BOUNDARY_PARAM') / 10000),
        maximum: int('PETCATCH_MAX_OVERALL_DIFFICULTY'),
        increase: int('PETCATCH_INCREASE_PARAM'),
        reduce: int('PETCATCH_REDUCE_PARAM'),
        influence: int('PETCATCH_MAX_LEVEL_INFLUENCE_RANGE'),
        fortune: int('FOOD_FORTUNE_VALUE'),
        bonuses,
        survey,
        levelFallback,
        lucky,
    }
    valid(value.maximum > 0, 'Invalid catch difficulty denominator')
    models.set(tables, value)
    return value
}

// Current06024811/12: translated XZ ray parity, (0,1] edge parameter,
// inclusive height. Do not replace the polygon with its bounding box.
function inside(area, p) {
    if (p.y < area.pos.y || p.y > f(area.pos.y + area.height)) return false
    let hits = 0,
        last = area.vertices.at(-1)
    const point = (v) => ({ x: f(v.x + area.pos.x), z: f(v.z + area.pos.z) })
    let a = point(last)
    for (const v of area.vertices) {
        const b = point(v)
        if (a.z !== b.z) {
            const t = f(f(p.z - a.z) / f(b.z - a.z))
            if (t > 0 && t <= 1 && f(a.x + f(f(b.x - a.x) * t)) >= p.x) hits++
        }
        a = b
    }
    return hits % 2 === 1
}
const list = (text) => {
    if (!text) return []
    const values = String(text).split('|').map(Number)
    valid(values.every(integer), 'Malformed catch pity parameters')
    return values
}
function pityParameters(card, prefix) {
    let groups = pities.get(card)
    if (!groups) pities.set(card, (groups = new Map()))
    if (!groups.has(prefix))
        groups.set(prefix, {
            starts: list(card[prefix + 'StartNum']),
            ups: list(card[prefix + 'UpRate']),
            hard: list(card[prefix + 'GuaranteeNum']),
        })
    return groups.get(prefix)
}

// Inputs are server facts. This function implements the current client's
// calculation; the LOCAL roll precision/lifetime remain separate policy.
export function calculatePetCatchRate(tables, card, input) {
    valid(integer(card.isFixed) && [0, 1].includes(card.isFixed), 'Invalid fixed catch mode')
    if (card.isFixed) {
        valid(integer(card.fixedValue), 'Invalid fixed catch probability')
        return Math.max(0, Math.min(10000, card.fixedValue))
    }
    const m = model(tables),
        {
            level,
            hp,
            maxHp,
            modulus,
            radian,
            power,
            survey,
            food = 0,
            worldBonus = 0,
            difficulty,
            monsterType,
            used = 0,
        } = input
    valid(
        [level, modulus, radian, survey, food, worldBonus, used].every(integer) &&
            level > 0 &&
            Number.isFinite(hp) &&
            Number.isFinite(maxHp) &&
            maxHp > 0 &&
            hp >= 0 &&
            hp <= maxHp &&
            ((typeof power === 'bigint' && power >= 0n && power <= 0x7fffffffffffffffn) ||
                (Number.isSafeInteger(power) && power >= 0)) &&
            [1, 2, 3].includes(monsterType) &&
            integer(difficulty),
        'Incomplete authoritative catch inputs',
    )
    const x = card.catchModulus + food + worldBonus,
        exactPower = BigInt(power),
        lp = level
    valid(integer(x) && x > 0, 'Invalid effective catch card coefficient')
    const overall = lp + Math.trunc(f(f(f(f(f(hp) / f(maxHp)) * 100) * f(radian)) / 10000)) - survey + 1
    valid(Number.isSafeInteger(overall) && Math.abs(overall) < 100000, 'Catch overall difficulty overflow')
    let base
    if (x <= overall) {
        if (x >= lp) base = f(f(f(x - lp) * f(x - lp)) / f(2 * x * (overall - lp) + 1)) + m.boundary
        else base = f(m.boundary * f(1 - f(f(overall) / f(m.maximum))))
    } else base = Math.max(f(1 - f(f(f(overall + lp) / f(x)) / 2)), m.boundary)
    base = f(base)
    let factor = Math.min(
        f(floatInteger(exactPower + BigInt(m.reduce)) / f(lp + m.increase)),
        f(f(m.influence) / 10000),
    )
    if (exactPower < BigInt(lp)) {
        const decay = tables.find('pet_level_decay', lp - Number(exactPower)),
            key = { 1: 'bossCatchDeacy', 2: 'elitelCatchDeacy', 3: 'normalCatchDeacy' }[monsterType]
        valid(decay && integer(decay[key]), 'Missing catch power decay configuration')
        factor = f(f(decay[key]) / 10000)
    }
    let percent = f(Math.min(f(f(f(base * f(modulus)) / 10000) * factor), 1) * 100)
    const prefix = { 1: 'boss', 2: 'elite', 3: 'normal' }[monsterType],
        { starts, ups, hard } = pityParameters(card, prefix),
        index = difficulty - 1
    if (difficulty > 0 && index < starts.length && used >= starts[index]) {
        if (hard[index] > 0 && used + 1 >= hard[index]) percent = 100
        else if (index < ups.length)
            percent = f(percent * f(Math.pow(f(f(ups[index]) / 10000), f(used + 1 - starts[index]))))
    }
    valid(Number.isFinite(percent), 'Nonfinite catch probability')
    //0600fb4c rounds to two percent decimals and retains at least0.01% for
    // the nonfixed calculation. Wire11914 is integer basis points.
    return percent >= 100 ? 10000 : Math.max(1, Math.min(10000, Math.floor(f(f(percent * 100) + 0.5))))
}

export function currentPetCatchInputs(c, target, card, used) {
    const m = model(c.tables),
        { state, tables } = c,
        species = tables.find('pet', target.petId),
        current = state.combat?.entities?.[target.id]
    valid(species, 'Missing catch species')
    valid(
        !state.rebornDoors || typeof c.rebornDoors?.sceneWorldLevel === 'function',
        'Missing catch scene difficulty source',
    )
    const difficulty = c.rebornDoors?.sceneWorldLevel(state) ?? selectedWorldDifficulty(tables, state)
    const pos = state.world.pos
    valid(pos && ['x', 'y', 'z'].every((k) => Number.isFinite(pos[k])), 'Missing authoritative catch actor position')
    const p = Object.fromEntries(['x', 'y', 'z'].map((k) => [k, f(pos[k] / 100)]))
    let size = Infinity,
        worldBonus = 0
    for (const row of m.bonuses.get(`${card.type}:${difficulty}`) ?? [])
        if (row.area.mapId === state.world.map_id && row.area.size < size && inside(row.area, p)) {
            size = row.area.size
            worldBonus = row.amount
        }
    const lv = state.petHandbook?.[target.petId]?.lv ?? 1,
        survey = m.survey.get(`${target.petId}:${lv}`) ?? m.levelFallback.get(lv)
    const powerText = String(state.player.attr_infos.attrs.find((a) => a.attr_id === 22)?.attr_val ?? '0')
    valid(/^\d+$/.test(powerText) && BigInt(powerText) <= 0x7fffffffffffffffn, 'Invalid catch power balance')
    const food = [...activeHeroFoodElements(c)].some((id) => m.lucky.has(id)) ? m.fortune : 0
    return {
        level: target.enemy.level,
        hp: current?.hp ?? target.enemy.max_hp,
        maxHp: target.enemy.max_hp,
        modulus: species.catchModulus,
        radian: species.catchRadianModulus,
        power: BigInt(powerText),
        survey,
        food,
        worldBonus: worldBonus + (explorationBonus(tables, state)?.catch ?? 0),
        difficulty,
        monsterType: tables.find('enemy', target.enemy.config_id)?.enemyType,
        used,
    }
}
