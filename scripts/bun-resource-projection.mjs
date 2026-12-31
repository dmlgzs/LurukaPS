import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { runtimeAssets } from './bun-resources.mjs'

const sourceFields = new Map([
    ['configs/current-break-catalog.json', 'source'],
    ['configs/npc-arena-elements.json', 'sources'],
    ['configs/npc-arena-damage.json', 'sources'],
])
const exactJson = new Set(['configs/protocol.json', 'configs/protocol-compatibility.json'])
const space = (c) => c === ' ' || c === '\r' || c === '\n' || c === '\t'
const parse = (text) => JSON.parse(text.replace(/^\uFEFF/, ''))
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Copy JSON tokens verbatim: no numeric round-trip, Unicode normalization or
// changes to whitespace inside strings. This executes only in the build.
export function compactJson(text) {
    const chunks = []
    let quoted = false,
        escaped = false,
        start = 0
    for (let i = 0; i < text.length; i++) {
        const c = text[i]
        if (quoted) {
            if (escaped) escaped = false
            else if (c === '\\') escaped = true
            else if (c === '"') quoted = false
        } else if (c === '"') quoted = true
        else if (space(c)) {
            if (start < i) chunks.push(text.slice(start, i))
            start = i + 1
        }
    }
    chunks.push(text.slice(start))
    return chunks.join('')
}

function valueEnd(text, start) {
    let quoted = false,
        escaped = false,
        depth = 0
    for (let i = start; i < text.length; i++) {
        const c = text[i]
        if (quoted) {
            if (escaped) escaped = false
            else if (c === '\\') escaped = true
            else if (c === '"') {
                quoted = false
                if (!depth) return i + 1
            }
        } else if (c === '"') quoted = true
        else if (c === '{' || c === '[') depth++
        else if (c === '}' || c === ']') {
            if (!depth) return i
            if (!--depth) return i + 1
        } else if (!depth && (c === ',' || space(c))) return i
    }
    return text.length
}

function* members(text, start) {
    let i = start
    while (space(text[i]) || text[i] === '\uFEFF') i++
    if (text[i++] !== '{') throw Error('Expected a catalogue object')
    while (true) {
        while (space(text[i])) i++
        if (text[i] === '}') return
        const keyStart = i,
            keyEnd = valueEnd(text, i),
            key = JSON.parse(text.slice(i, keyEnd))
        i = keyEnd
        while (space(text[i])) i++
        if (text[i++] !== ':') throw Error('Expected a catalogue property')
        while (space(text[i])) i++
        const start = i,
            end = valueEnd(text, i)
        yield { key, keyStart, start, end }
        i = end
        while (space(text[i])) i++
        if (text[i] === '}') return
        if (text[i++] !== ',') throw Error('Expected a catalogue separator')
    }
}

export function projectRuntimeResource(name, input) {
    const relative = name.replaceAll('\\', '/')
    if (!relative.endsWith('.json') || exactJson.has(relative) || /^configs\/wire[^/]*\.json$/i.test(relative))
        return { bytes: input, removedSourceRecords: 0 }
    const text = input.toString('utf8')
    if (!Buffer.from(text, 'utf8').equals(input)) throw Error('Runtime JSON is not valid UTF-8: ' + relative)
    const expected = parse(text),
        field = sourceFields.get(relative)
    let result = text,
        removedSourceRecords = 0
    if (field) {
        const elements = [...members(text, 0)].find((member) => member.key === 'elements')
        if (!elements || !expected.elements || Array.isArray(expected.elements))
            throw Error('Runtime catalogue has no element map: ' + relative)
        const chunks = []
        let cursor = 0
        for (const member of members(text, elements.start)) {
            const row = expected.elements[member.key]
            if (!row || !row.config || typeof row.config !== 'object' || Array.isArray(row.config))
                throw Error('Runtime catalogue has no config: ' + relative + ':' + member.key)
            if (!Object.hasOwn(row, field)) continue
            const kept = [...members(text, member.start)].filter((entry) => entry.key !== field)
            chunks.push(text.slice(cursor, member.start))
            chunks.push('{' + kept.map((entry) => text.slice(entry.keyStart, entry.end)).join(',') + '}')
            cursor = member.end
            delete row[field]
            removedSourceRecords++
        }
        chunks.push(text.slice(cursor))
        result = chunks.join('')
    }
    const bytes = Buffer.from(compactJson(result), 'utf8')
    if (!isDeepStrictEqual(parse(bytes.toString('utf8')), expected))
        throw Error('Runtime resource projection changed values: ' + relative)
    return { bytes, removedSourceRecords }
}

export function prepareRuntimeAssets(root, { project = true } = {}) {
    const canonicalRoot = fs.realpathSync(root),
        directory = fs.mkdtempSync(path.join(canonicalRoot, '.bun-resources-')),
        files = [],
        assets = []
    const cleanup = () => {
        const resolved = path.resolve(directory)
        if (path.dirname(resolved) !== canonicalRoot || !path.basename(resolved).startsWith('.bun-resources-'))
            throw Error('Refusing to remove an unrelated resource directory')
        fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
    try {
        for (const file of runtimeAssets(root)) {
            const relative = path.relative(root, file).replaceAll('\\', '/'),
                input = fs.readFileSync(file),
                transformed = project
                    ? projectRuntimeResource(relative, input)
                    : { bytes: input, removedSourceRecords: 0 },
                target = path.join(directory, relative)
            fs.mkdirSync(path.dirname(target), { recursive: true })
            fs.writeFileSync(target, transformed.bytes, { flag: 'wx' })
            assets.push(target)
            files.push({
                path: relative,
                originalBytes: input.length,
                embeddedBytes: transformed.bytes.length,
                originalSha256: hash(input),
                embeddedSha256: hash(transformed.bytes),
                removedSourceRecords: transformed.removedSourceRecords,
            })
        }
        return {
            directory: path.basename(directory),
            assets,
            report: {
                enabled: project,
                format: 1,
                originalBytes: files.reduce((n, file) => n + file.originalBytes, 0),
                embeddedBytes: files.reduce((n, file) => n + file.embeddedBytes, 0),
                files,
            },
            cleanup,
        }
    } catch (error) {
        cleanup()
        throw error
    }
}
