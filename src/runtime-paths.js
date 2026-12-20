import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const sourceBase = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const standalone = typeof Bun !== 'undefined' && Bun.isStandaloneExecutable === true
export const runtimeBase = standalone ? path.dirname(process.execPath) : sourceBase
export const resourceUrl = (name) => pathToFileURL(path.join(runtimeBase, name))

// Compiled JSON imports retain module-like identity and restart semantics,
// while policies remain editable beside the executable, as under Node.
const json = new Map()
export function resourceJson(name) {
    if (!json.has(name)) json.set(name, JSON.parse(fs.readFileSync(resourceUrl(name), 'utf8').replace(/^\uFEFF/, '')))
    return json.get(name)
}
