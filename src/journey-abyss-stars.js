import { readDraftField } from './dirty-rows.js'
import { abyssTables } from './abyss-catalog.js'
import { activeAbyssRotation } from './abyss-rotation.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const ids = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)

export function journeyAbyssStarsRule(tables, tokens) {
    const [kind, mode, target] = tokens
    if (kind !== 13124 || tokens.length !== 3 || !positive(mode) || !positive(target)) return false
    const current = abyssTables(tables),
        config = current.find('abbys_mode', mode)
    if (!config || ![1, 2, 3].includes(mode)) return false
    const lists = mode === 3 ? current.get('abbys_time').map((row) => ids(row.level)) : [ids(config.level)]
    return lists.some(
        (list) =>
            list.length > 0 &&
            new Set(list).size === list.length &&
            list.every(
                (id) =>
                    positive(id) &&
                    current.find('abbys_level', id)?.mode === mode &&
                    positive(current.find('abbys_level', id)?.star),
            ) &&
            list.reduce((sum, id) => sum + current.find('abbys_level', id).star, 0) >= target,
    )
}

export function journeyAbyssStars(tables, state, mode, now, facts = new Map()) {
    // Rotation must use the canonical request/login clock. A pure legacy
    // caller without one cannot select a season from the machine wall clock.
    if (mode === 3 && !Number.isSafeInteger(now)) return null
    const key = 'abyss-stars:' + mode
    if (facts.has(key)) return facts.get(key)
    const current = abyssTables(tables),
        abyss = readDraftField(state, 'abyss')
    let definition = current.find('abbys_mode', mode),
        saved = abyss?.modes?.[mode]
    if (mode === 3) {
        definition = activeAbyssRotation(current, now)
        saved = definition && abyss?.rotation?.id === definition.id ? abyss.rotation : undefined
    }
    const list = ids(definition?.level)
    ensure(
        new Set(list).size === list.length && list.every(positive),
        'Invalid abyss mode star membership',
        ErrorCode.GameConfig,
    )
    ensure(saved === undefined || object(saved), 'Invalid saved abyss mode progress', ErrorCode.GameConfig)
    ensure(
        saved?.levels === undefined || object(saved.levels),
        'Invalid saved abyss level progress',
        ErrorCode.GameConfig,
    )
    let total = 0
    for (const id of list) {
        const config = current.find('abbys_level', id),
            old = saved?.levels?.[id]
        ensure(
            config?.mode === mode && positive(config.star),
            'Invalid abyss mode star configuration',
            ErrorCode.GameConfig,
        )
        ensure(old === undefined || object(old), 'Invalid saved abyss level', ErrorCode.GameConfig)
        const stars = old?.star_num ?? 0,
            passed = old?.passed ?? false
        ensure(
            Number.isSafeInteger(stars) && stars >= 0 && stars <= config.star && typeof passed === 'boolean',
            'Invalid saved abyss level stars',
            ErrorCode.GameConfig,
        )
        if (passed) total += stars
    }
    // Only read the small sealed level facts. Observation must not clone
    // complete challenge formations or serialize a full abyss snapshot.
    facts.set(key, total)
    return total
}
