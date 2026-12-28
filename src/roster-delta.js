// Most revisions only change fields, or append to the same ordered roster.
// Build the membership index only at the first mismatch. Keep wire order and
// compare the original IDs directly, including uint64 strings.
export function removedIds(before, rows, field = 'guid') {
    let index
    return before.filter((id, i) => {
        if (i < rows.length && rows[i][field] === id) return false
        if (!index) {
            index = new Set()
            for (const row of rows) index.add(row[field])
        }
        return !index.has(id)
    })
}

// PetStore reads deletion GUIDs independently of profile updates. Suppress
// survivors only for an isolated release with exactly the expected removals.
export function bagDelta(field, before, rows, released, profiles = rows) {
    const guid = removedIds(before, rows)
    if (released?.length && guid.length === released.length && before.length === rows.length + guid.length) {
        const expected = new Set(released)
        if (guid.every((id) => expected.has(id))) return { guid }
    }
    return { [field]: profiles, guid }
}

function isNewRow(before) {
    let index
    return ({ guid }, i) => {
        if (i < before.length && before[i] === guid) return false
        index ??= new Set(before)
        return !index.has(guid)
    }
}

export function addedRows(before, rows) {
    return rows.filter(isNewRow(before))
}

export function hasNewRow(before, rows) {
    return rows.some(isNewRow(before))
}
