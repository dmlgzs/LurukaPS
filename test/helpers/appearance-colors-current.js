import assert from 'node:assert/strict'

// Current AvatarManager.ColorStringToInt06029a0d, not packed RGBA.
export function encodeAppearanceRgb(rgb) {
    assert(Number.isInteger(rgb) && rgb >= 0 && rgb <= 0xffffff)
    return 1000000 + rgb
}
