import protobuf from 'protobufjs'

const camel = (name) => name.replace(/_+(\w)/g, (_, letter) => letter.toUpperCase())
// Writes 64-bit integers as bare numbers, like the recorder does.
class Long64 {
    constructor(text) {
        this.text = text
    }
    toJSON() {
        return `\u0001${this.text}\u0001`
    }
}
function recorded(type, value) {
    const result = { isRecycled: false, refCount: 0 }
    for (const [name, item] of Object.entries(value)) {
        const field = type.fields[name],
            one = (entry) =>
                field.resolvedType instanceof protobuf.Type
                    ? recorded(field.resolvedType, entry)
                    : /64$/.test(field.type)
                      ? new Long64(entry)
                      : entry
        result[camel(name) + (field.repeated && !name.endsWith('s') ? 's' : '')] = field.repeated
            ? item.map(one)
            : one(item)
    }
    return result
}
const line = (direction, msg) =>
    JSON.stringify({ timestamp: '2026-12-28T00:00:00.0000000+08:00', direction, msg }).replace(
        /"\\u0001(-?\d+)\\u0001"/g,
        '$1',
    )

// The login a test client received, as the recorder would have written it.
export function officialCapture(protocol, trace, { points = [10050], unclaimed = 0, mails = [], entered = true } = {}) {
    let pushSeq = 0
    const receive = (name, value) => {
        const entry = protocol.byName.get(name)
        return line('receive', {
            msgId: entry.id,
            errorId: 0,
            seqNo: 0,
            bytes: null,
            protoData: recorded(protocol.type(entry.rsp), value),
            pushSeq: ++pushSeq,
        })
    }
    const lines = [line('send', { msgId: 5001, protoData: { reconnect: false }, pushSeq: 0 })]
    for (const frame of trace) {
        const entry = protocol.byId.get(frame.id)
        if (!frame.error && entry?.rsp) lines.push(receive(entry.name, protocol.decode(entry.rsp, frame.payload)))
    }
    // This server sends the points with the map, the official one before it.
    lines.push(receive('CSProtoWorldMapPointSync', { u32s: points }))
    if (!entered) return lines
    lines.push(
        receive('CSProtoEnterWorldMap', {}),
        receive('CSProtoGetMailboxSummary', {
            summary: { total_visible_count: unclaimed, unclaimed_reward_mail_count: unclaimed },
        }),
    )
    if (mails.length) lines.push(receive('CSProtoListMails', { mails, has_more: false }))
    return lines
}
