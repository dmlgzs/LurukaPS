import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'

export function sqliteNative(root) {
    const require = createRequire(path.join(root, 'package.json'))
    const packageRoot = path.dirname(require.resolve('better-sqlite3/package.json'))
    // Use the installed driver's own platform/architecture/libc selection.
    // Its platform subpath statically requires that exact prebuilt addon.
    const binary = require(path.join(packageRoot, 'lib/binding.js')).getPrebuildPath()
    if (!binary) throw Error(`Missing SQLite prebuild for ${process.platform}/${process.arch}`)
    const target = path.basename(binary, '.node')
    return {
        target,
        entry: require.resolve(`better-sqlite3/${target}`),
        binary,
        sha256: createHash('sha256').update(fs.readFileSync(binary)).digest('hex'),
    }
}
