import { markAchievementSource } from './dirty-rows.js'
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    positive = (value) => uint(value) && value > 0,
    object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    warned = new Set()

function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[appearance-save-progress] ' + JSON.stringify({ reason, action: 'preserve-optional-history' }))
    } catch {
        // Optional statistics must not stop a valid appearance save.
    }
}

// Current AvatarManager.ColorStringToInt/ColorIntToString use RGB+1000000.
// In-range legacy values below the offset render white. The native -1 sentinel
// and out-of-range values do not prove a color for this optional statistic.
function rgb(value) {
    if (!uint(value) || value > 17777215) return null
    return value < 1000000 ? 0xffffff : value - 1000000
}
function different(colors) {
    for (let i = 0; i < 4; i++) {
        const left = rgb(colors[i]),
            right = rgb(colors[i + 4])
        if (left !== null && right !== null && left !== right) return true
    }
    return false
}
function progress(state) {
    const saved = state.appearanceSaveProgress,
        playerId = state.player?.basic_info?.id
    if (saved === undefined) return { version: 1, playerId }
    const fact = saved?.heterochromia
    if (
        !object(saved) ||
        saved.version !== 1 ||
        !positive(playerId) ||
        saved.playerId !== playerId ||
        (fact !== undefined &&
            (!object(fact) ||
                fact.source !== '9805-eye-colors' ||
                !positive(fact.at) ||
                !Array.isArray(fact.colors) ||
                fact.colors.length !== 8 ||
                !fact.colors.every(uint) ||
                !different(fact.colors)))
    ) {
        diagnose('unverifiable-appearance-save-fact')
        return null
    }
    return saved
}

export function savedDifferentEyesRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 1 &&
        tokens[0] === 15081 &&
        tables.find('common_condition', 15081)?.name === 'PlayerDifEyes'
    )
}
export function savedDifferentEyesValue(tables, state, tokens) {
    if (!savedDifferentEyesRule(tables, tokens)) return null
    const saved = progress(state)
    return saved === null ? null : saved.heterochromia ? 1 : 0
}
export function recordDifferentEyesSave(c, request) {
    // Current LoadEyeColorsByIndex06029e4c creates two four-channel halves.
    // Require an explicit eye patch, not a thumbnail update or login snapshot.
    const part = request.parts?.find((part) => part.type === 3)
    if (!part?.colors?.length) return false
    const colors = Array(8).fill(0xffffffff)
    for (const color of part.colors) {
        const index = color.index ?? 0,
            value = color.color_id ?? 0
        if (uint(index) && index < 8 && uint(value)) colors[index] = value
    }
    if (!different(colors)) return false
    const saved = progress(c.state)
    if (!saved || saved.heterochromia) return false
    if (!positive(c.now) || !positive(c.state.player?.basic_info?.id) || !savedDifferentEyesRule(c.tables, [15081])) {
        diagnose('appearance-save-source-unavailable')
        return false
    }
    markAchievementSource(c.state, 'saved-eyes')
    c.state.appearanceSaveProgress = { ...saved, heterochromia: { source: '9805-eye-colors', at: c.now, colors } }
    return true
}
