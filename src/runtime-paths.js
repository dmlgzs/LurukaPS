import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const sourceBase = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const standalone = typeof Bun !== 'undefined' && Bun.isStandaloneExecutable === true
export const runtimeBase = standalone ? path.dirname(process.execPath) : sourceBase
const embeddedBase =
    typeof __LURUKAPS_EMBEDDED_RESOURCE_DIR__ === 'string'
        ? path.join(sourceBase, __LURUKAPS_EMBEDDED_RESOURCE_DIR__)
        : sourceBase
const bundled = new Set(['configs', 'proto', 'web']),
    directories = new Map()

// Select each whole resource directory once. Existing deployments may keep
// their complete external directories; otherwise AOT reads its embedded copy.
// Writable data and explicitly supplied project roots always stay on disk.
export function resourcePath(name, base = runtimeBase) {
    const [directory, ...rest] = name.split(/[\\/]/)
    if (!standalone || path.relative(runtimeBase, path.resolve(base)) || !bundled.has(directory))
        return path.join(base, name)
    if (!directories.has(directory)) {
        const external = path.join(runtimeBase, directory)
        directories.set(directory, fs.existsSync(external) ? external : path.join(embeddedBase, directory))
    }
    return path.join(directories.get(directory), ...rest)
}
export const resourceUrl = (name) => pathToFileURL(resourcePath(name))

// Compiled JSON imports retain module-like identity and restart semantics,
// while complete external resource directories remain usable as overrides.
const json = new Map()
export function resourceJson(name) {
    if (!json.has(name)) json.set(name, JSON.parse(fs.readFileSync(resourceUrl(name), 'utf8').replace(/^\uFEFF/, '')))
    return json.get(name)
}
