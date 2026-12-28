// WOT_Elevator (WorldMap.proto) uses table-defined positions, not a blueprint
// or packed virtual-state controllers. In the current forest elevator, slot0
// is the damaged position; repair initializes step1 and travel uses slots1/2.
export function worldElevatorFloors(row, spawner) {
    if (spawner.objectType !== 19) return null
    const floors = new Set()
    for (const token of String(row.expandParams ?? '').split('|')) {
        const [name, value, ...extra] = token.split('#')
        if (!name.startsWith('elevator_floor_')) continue
        if (!/^elevator_floor_\d+$/.test(name) || extra.length) return []
        const floor = Number(name.slice('elevator_floor_'.length)),
            position = String(value ?? '').split(',')
        if (
            !Number.isSafeInteger(floor) ||
            floor > 0xffff ||
            floors.has(floor) ||
            position.length !== 3 ||
            position.some((v) => !v.trim() || !Number.isFinite(Number(v)))
        )
            return []
        floors.add(floor)
    }
    return [...floors].filter((floor) => floor > 0)
}
