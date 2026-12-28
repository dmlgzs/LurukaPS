// Resolve authored membership only. No player-position guess or old-table fallback.
export function declaredWorldAreas(areas, mapId, text) {
    const parts = String(text ?? '')
        .split('|')
        .filter(Boolean)
    if (!parts.length || !parts.every((p) => /^[1-9]\d*$/.test(p))) return null
    const result = new Set()
    for (const part of parts) {
        let id = Number(part)
        const seen = new Set()
        while (id > 0) {
            const row = areas.get(id)
            if (!row || row.sceneId !== mapId || seen.has(id)) return null
            seen.add(id)
            result.add(id)
            const parent = row.mainArea ?? 0
            if (!Number.isSafeInteger(parent) || parent < 0) return null
            id = parent
        }
    }
    return result
}
