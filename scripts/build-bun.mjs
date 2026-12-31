import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { externalResources, dynamicEntrypoints } from './bun-resources.mjs'
import { prepareRuntimeAssets } from './bun-resource-projection.mjs'
import { sourceRevision } from '../src/build-info.js'
import { sqliteNative } from './bun-sqlite.mjs'
import { Protocol } from '../src/protocol.js'
import { generateProtocolCodecs } from './protocol-codecs.mjs'
import { windowsMetadata, setWindowsVersion } from './bun-windows.mjs'

if (!process.versions.bun) throw Error('Run this build with Bun')
const functionSource = !process.argv.includes('--no-function-source')
const root = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'))
const index = process.argv.indexOf('--outdir')
const output = path.resolve(
    index < 0 ? path.join(root, 'dist', `bun-${process.platform}-${process.arch}`) : process.argv[index + 1],
)
if (output === root || output === path.dirname(root)) throw Error('Build output must be a separate directory')
if (fs.existsSync(output) && fs.readdirSync(output).length) throw Error('Build output must be empty: ' + output)
fs.mkdirSync(output, { recursive: true })
const rewritten = []
const sqlite = sqliteNative(root)
const revision = sourceRevision(root)
const codecs = generateProtocolCodecs(new Protocol(root, { codecs: null, prepareCodecs: true }))
const entries = new Set([path.join(root, 'src/main.js')])
function scan(directory) {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, item.name)
        if (item.isDirectory()) scan(file)
        else if (/\.m?js$/.test(item.name))
            for (const entry of dynamicEntrypoints(fs.readFileSync(file, 'utf8'), file, root)) {
                if (!fs.existsSync(entry)) throw Error('Missing runtime module: ' + entry)
                entries.add(entry)
            }
    }
}
for (const directory of ['src', 'scripts']) scan(path.join(root, directory))
const executable = process.platform === 'win32' ? 'LurukaPS-server.exe' : 'LurukaPS-server'
const metadata = process.platform === 'win32' ? windowsMetadata(root) : undefined
const { productVersion, ...windows } = metadata ?? {}
const resources = prepareRuntimeAssets(root, { project: !process.argv.includes('--no-resource-projection') })
let result
try {
    result = await Bun.build({
        root,
        entrypoints: [...entries],
        target: 'bun',
        minify: true,
        define: {
            __LURUKAPS_SOURCE_REVISION__: JSON.stringify(revision),
            __LURUKAPS_EMBEDDED_RESOURCE_DIR__: JSON.stringify(resources.directory),
        },
        plugins: [
            {
                name: 'lurukaps-runtime-resources',
                setup(build) {
                    build.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: sqlite.entry }))
                    build.onLoad({ filter: /[/\\](src|scripts)[/\\].*\.m?js$/, namespace: 'file' }, (args) => {
                        const relative = path.relative(root, args.path)
                        if (relative === path.join('src', 'protocol-codecs.js'))
                            return { contents: codecs.source, loader: 'js' }
                        if (!['src', 'scripts'].some((name) => relative.startsWith(name + path.sep))) return
                        const contents = externalResources(fs.readFileSync(args.path, 'utf8'), args.path, root)
                        if (contents === undefined) return
                        rewritten.push(relative.replaceAll('\\', '/'))
                        return { contents, loader: 'js' }
                    })
                },
            },
        ],
        compile: {
            aot: true,
            trim: true,
            functionSource,
            assets: resources.assets,
            outfile: path.join(output, executable),
            ...(metadata ? { windows } : {}),
        },
    })
} finally {
    resources.cleanup()
}
for (const log of result.logs) console.log(log)
if (!result.success) throw Error('Bun AOT compilation failed')
if (metadata) setWindowsVersion(root, path.join(output, executable), metadata)
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(output, 'LICENSE'))
fs.writeFileSync(
    path.join(output, 'build-info.json'),
    JSON.stringify(
        {
            aot: true,
            functionSource,
            bun: process.versions.bun,
            platform: process.platform,
            arch: process.arch,
            ...(metadata
                ? {
                      windows: {
                          ...windows,
                          icon: path.relative(root, windows.icon).replaceAll('\\', '/'),
                          productVersion,
                      },
                  }
                : {}),
            sourceRevision: revision,
            protocolCodecs: { count: codecs.count, signature: codecs.signature },
            embeddedResources: resources.report.files.map((file) => file.path),
            resourceProjection: resources.report,
            sqlite: { target: sqlite.target, binary: path.basename(sqlite.binary), sha256: sqlite.sha256 },
            rewrittenResources: rewritten.sort(),
            runtimeEntries: [...entries].map((file) => path.relative(root, file).replaceAll('\\', '/')),
        },
        null,
        2,
    ) + '\n',
)
fs.writeFileSync(
    path.join(output, 'RUN.txt'),
    [
        'LurukaPS Bun AOT',
        ...(process.platform === 'win32' ? [] : [`After extracting an artifact ZIP: chmod +x ${executable}`]),
        `Start ${executable} from this directory. No Node or Bun installation is needed.`,
        'Default configs, proto and web are embedded. No external copies are required.',
        'An external configs, proto or web directory overrides that entire directory after restart; supply a complete matching set of files.',
        'Place the complete Tables export beside the executable: Tables/Tables, Tables/Config and Tables/tables_index.json.',
        'The parent directory Tables/Tables layout remains supported when no local Tables export exists. LURUKAPS_TABLES overrides both.',
        'The external table export must include its original tables_index.json.',
        'Runtime databases and logs default to data beside the executable. Existing environment overrides remain supported.',
        `Use ${executable} --check-runtime to test isolated snapshots, SQLite and the writer without opening a real save.`,
    ].join('\n') + '\n',
)
console.log(
    JSON.stringify({
        executable: path.join(output, executable),
        aot: true,
        sqlite: sqlite.target,
        resourceModules: rewritten.length,
    }),
)
