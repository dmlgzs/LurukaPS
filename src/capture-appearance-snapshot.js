const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const warned = new Set()

// Both PetSpecialCatch and PetSpecialKill use the approved mixed-class rule.
export function incrementSpecialClasses(counts, special) {
    counts[special]++
    if (special === 3 || special === 5) {
        counts[special === 3 ? 1 : 4]++
        counts[2]++
    }
}

// Raw evidence only: whether mixed appearances count toward their components
// belongs to a separately approved condition policy, not this snapshot writer.
export function captureAppearanceSnapshot(pet) {
    const zero = (field) => (pet?.[field] === undefined ? 0 : pet[field]),
        special = zero('special'),
        color = zero('color'),
        colorful = zero('colorful')
    if (
        pet &&
        typeof pet === 'object' &&
        !Array.isArray(pet) &&
        [special, color, colorful].every(uint) &&
        special <= 5 &&
        ([1, 3].includes(special) ? color > 0 && colorful === 0 : color === 0) &&
        ([4, 5].includes(special) ? colorful > 0 && color === 0 : colorful === 0)
    )
        return { version: 1, special, color, colorful }
    const key = String(pet?.config_id ?? '') + ':' + special
    if (!warned.has(key)) {
        warned.add(key)
        if (warned.size > 128) warned.delete(warned.values().next().value)
        try {
            console.warn(
                '[capture-appearance] ' +
                    JSON.stringify({
                        reason: 'invalid-success-appearance',
                        pet_id: pet?.config_id,
                        action: 'omit-optional-history',
                    }),
            )
        } catch {
            // Optional evidence must not block an otherwise valid capture.
        }
    }
    return null
}
