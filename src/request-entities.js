import { readDraftField } from './dirty-rows.js'

const keyOf = (key) => String(key)
const view = (state, source) => source.split('.').reduce((value, key) => readDraftField(value, key), state)
export function ownedEntity(context, source, key) {
    if (context.requestWork) return context.requestWork.get(source, key)
    return view(context.state, source)?.find((row) => keyOf(row.guid) === keyOf(key))
}
export function patchEntity(context, source, key, fields) {
    if (context.requestWork) {
        const row = context.requestWork.patch(source, key, fields),
            parts = source.split('.'),
            field = parts.pop(),
            parent = parts.reduce((value, part) => value[part], context.state)
        parent[field] = view(context.state, source).map((item) => (keyOf(item.guid) === keyOf(key) ? row : item))
        return row
    }
    const rows = source.split('.').reduce((value, part) => value[part], context.state),
        row = rows.find((item) => keyOf(item.guid) === keyOf(key))
    return Object.assign(row, fields)
}
