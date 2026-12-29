import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint32 = (value, name) => {
    ensure(Number.isInteger(value) && value >= 0 && value <= 0xffffffff, `Invalid ${name}`)
    return value
}
const int32 = (value, name) => {
    ensure(Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff, `Invalid ${name}`)
    return value
}
function markFields(state, input, existing, guid) {
    const mapId = uint32(input.map_id ?? existing?.map_id ?? state.world.map_id, 'map id')
    ensure(mapId > 0, 'Invalid map id')
    const mark = {
        guid,
        map_id: mapId,
        mark_id: uint32(input.mark_id ?? existing?.mark_id ?? 0, 'mark id'),
        pos: String(input.pos ?? existing?.pos ?? ''),
        notes: String(input.notes ?? existing?.notes ?? ''),
        pos_x: int32(input.pos_x ?? existing?.pos_x ?? 0, 'mark x'),
        pos_y: int32(input.pos_y ?? existing?.pos_y ?? 0, 'mark y'),
        state: uint32(input.state ?? existing?.state ?? 0, 'mark state'),
        pos_z: int32(input.pos_z ?? existing?.pos_z ?? 0, 'mark z'),
        area_id: uint32(input.area_id ?? existing?.area_id ?? 0, 'mark area'),
        is_set_pos_y: Boolean(input.is_set_pos_y ?? existing?.is_set_pos_y ?? false),
    }
    ensure(mark.pos.length <= 1024, 'Map mark position is too long')
    // Both map panels count a UTF-8 leading byte in [198,234) as two
    // units. All other code points, including four-byte emoji, count as one.
    let width = 0
    for (const char of mark.notes) {
        const cp = char.codePointAt(0)
        width += cp >= 0x180 && cp < 0xa000 ? 2 : 1
        ensure(width <= 20, 'Map mark description is too long', ErrorCode.MapMarkDecLenLimit)
    }
    return mark
}
function nextGuid(state) {
    state.worldMarkNextGuid ??= 1
    ensure(
        Number.isInteger(state.worldMarkNextGuid) &&
            state.worldMarkNextGuid > 0 &&
            state.worldMarkNextGuid <= 0xffffffff,
        'Map mark identity exhausted',
    )
    const used = new Set((state.worldMarks ?? []).map((mark) => mark.guid))
    let guid = state.worldMarkNextGuid
    while (used.has(guid)) {
        guid++
        ensure(guid <= 0xffffffff, 'Map mark identity exhausted')
    }
    state.worldMarkNextGuid = guid + 1
    return guid
}
export function addWorldMark(state, input, tables) {
    const saved = state.worldMarks ?? []
    const existing = input.guid ? saved.find((mark) => mark.guid === input.guid) : undefined
    const mark = markFields(state, input, existing, input.guid ?? 0)
    ensure(
        tables.find('map_node', mark.mark_id)?.icon?.length,
        'Unknown map mark icon',
        ErrorCode.WorldMapMarkUpdateParamError,
    )
    if (existing) {
        ensure(
            existing.map_id === mark.map_id,
            'Map mark belongs to another map',
            ErrorCode.WorldMapMarkUpdateParamError,
        )
        Object.assign(existing, mark)
        return mark
    }
    // ModuleMapPointPanel.RefreshPoint limits each displayed map independently.
    const configured = Number(tables.get('game').find((row) => row.title === 'MAP_MARK_LIMIT')?.value)
    const limit = Number.isSafeInteger(configured) && configured > 0 ? configured : 100
    let count = 0
    for (const row of saved) if (row.map_id === mark.map_id) count++
    ensure(count < limit, 'Too many map marks', ErrorCode.MapMarkCountLimit)
    mark.guid ||= nextGuid(state)
    if (mark.guid >= (state.worldMarkNextGuid ?? 1)) state.worldMarkNextGuid = mark.guid + 1
    state.worldMarks ??= saved
    saved.push(mark)
    return mark
}
export function updateWorldMarks(state, infos) {
    const code = ErrorCode.WorldMapMarkUpdateParamError
    const marks = state.worldMarks ?? []
    ensure(Array.isArray(infos) && infos.length <= marks.length, 'Too many map mark updates', code)
    if (!infos.length) return []
    const byGuid = new Map(marks.map((mark) => [mark.guid, mark]))
    // AreaManager.UpdateSelfMark samples Y asynchronously. Its echoed notes
    // and icon may already be stale when the player edits a mark via 9127.
    const updates = infos.map((input) => {
        const mark = byGuid.get(input.guid)
        ensure(
            mark && input.guid > 0 && (input.map_id === undefined || input.map_id === mark.map_id),
            'Invalid map mark update',
            code,
        )
        byGuid.delete(input.guid)
        const y = int32(input.pos_y ?? mark.pos_y ?? 0, 'mark y')
        return { mark, y, set: input.is_set_pos_y ?? mark.is_set_pos_y }
    })
    return updates.map(({ mark, y, set }) => {
        mark.pos_y = y
        mark.is_set_pos_y = !!set
        return mark
    })
}
export function deleteWorldMarks(state, guids) {
    ensure(Array.isArray(guids) && guids.length <= 256, 'Too many map marks to delete')
    const ids = new Set(guids.filter((id) => id > 0))
    const deleted = (state.worldMarks ?? []).filter((mark) => ids.has(mark.guid)).map((mark) => mark.guid)
    state.worldMarks = (state.worldMarks ?? []).filter((mark) => !ids.has(mark.guid))
    if (ids.has(state.worldMarkTrace)) state.worldMarkTrace = 0
    return deleted
}
export function setWorldMarkTrace(state, guid) {
    ensure(Number.isInteger(guid) && guid >= 0 && guid <= 0xffffffff, 'Invalid map mark trace')
    if (guid)
        ensure(
            (state.worldMarks ?? []).some((mark) => mark.guid === guid),
            'Map mark not found',
        )
    state.worldMarkTrace = guid
    return guid
}
// MapStore.SyncMarkInfos merges 9126 messages in order. Marks are upserts,
// followed by deletions within each packet. An empty list is not a reset.
export function capturedWorldMarks(tables, messages) {
    const marks = new Map(),
        collected = new Set(),
        discovered = new Map()
    let highest = 0,
        trace = 0
    for (const message of messages) {
        for (const row of message.marks ?? []) {
            if (!row.guid || !row.map_id || !tables.find('map_node', row.mark_id)?.icon?.length) continue
            marks.set(row.guid, { ...row })
            highest = Math.max(highest, row.guid)
        }
        for (const guid of message.del_mark_list ?? []) {
            marks.delete(guid)
            if (guid === trace) trace = 0
        }
        if (message.trace) trace = message.trace
        for (const id of message.collect_ids ?? []) if (id) collected.add(id)
        for (const row of message.objs ?? [])
            if (row.map_id && row.obj_id) discovered.set(row.map_id + ':' + row.obj_id, { ...row })
    }
    return {
        worldCollectedIds: [...collected],
        worldDiscoveredObjects: [...discovered.values()],
        ...(marks.size && { worldMarks: [...marks.values()] }),
        ...(highest && { worldMarkNextGuid: highest + 1 }),
        ...(marks.has(trace) && { worldMarkTrace: trace }),
    }
}

export function worldMarkPayload(state, delMarkList = []) {
    return {
        marks: structuredClone(state.worldMarks ?? []),
        objs: structuredClone(state.worldDiscoveredObjects ?? []),
        trace: state.worldMarkTrace ?? 0,
        del_mark_list: [...delMarkList],
    }
}
