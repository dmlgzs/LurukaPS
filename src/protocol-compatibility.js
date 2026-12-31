// One schema for all connections. The Android registry records the observed
// client contracts. The server also accepts explicitly evidenced 1.0 requests
// whose types still exist in that same schema.
export function applyProtocolCompatibility(model, entries, unknown, nested) {
    for (const { id, name, req, androidRequest } of model.requests) {
        const entry = entries.get(id)
        if (!entry || entry.name !== name || entry.req !== androidRequest || typeof req !== 'string')
            throw Error(`Incompatible request binding ${id}`)
        entry.req = req
        delete entry.reqUnknown
        unknown.delete(id)
    }
    for (const id of model.pushOnlyReplies) {
        const entry = entries.get(id)
        if (entry?.rsp !== 'cs.ProtoNullRsp') throw Error(`Expected empty acknowledgement ${id}`)
        entry.pushOnly = true
    }
    // Preserve server property spelling for existing objects and saves.
    // Field numbers, protobuf types and JSON names are unchanged.
    for (const [message, from, to, tag] of model.properties) {
        const fields = nested.cs.nested[message]?.fields
        if (fields?.[from]?.id !== tag || fields[to]) throw Error(`Incompatible protocol field ${message}.${from}`)
        fields[to] = fields[from]
        delete fields[from]
    }
    // Legacy material and weekly teams used two extra enum values.
    // Preserve their numbers, without reinterpreting them as a new team type.
    const { TeamType, CampaignType } = nested.cs.nested
    for (const name of model.teamValues) {
        const number = CampaignType.values[name]
        if (!Number.isInteger(number) || Object.values(TeamType.values).includes(number))
            throw Error(`Invalid legacy team value ${name}`)
        TeamType.values['TT_COMPAT_' + name] = number
    }
}
