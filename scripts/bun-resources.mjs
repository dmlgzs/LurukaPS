import path from 'node:path'

export function dynamicEntrypoints(source, filename, root) {
    const entries = new Set()
    const patterns = [
        /\bimport\(\s*(['"])(\.{1,2}\/[^'"]+\.(?:m?js))\1\s*\)/g,
        /new URL\(\s*(['"])(\.{1,2}\/[^'"]+\.(?:m?js))\1\s*,\s*import\.meta\.url\s*\)/g,
    ]
    for (const pattern of patterns)
        for (const match of source.matchAll(pattern)) {
            const file = path.resolve(path.dirname(filename), match[2])
            const relative = path.relative(root, file).replaceAll('\\', '/')
            if (/^(src|scripts)\//.test(relative)) entries.add(file)
        }
    return entries
}

// Keep user policies and web resources beside the executable. Only compiler
// loader output is rewritten; the Node sources retain their native imports.
export function externalResources(source, filename, root) {
    let changed = false
    function target(relative) {
        const file = path.resolve(path.dirname(filename), relative)
        const name = path.relative(root, file).replaceAll('\\', '/')
        if (!/^(configs|web|data)\//.test(name)) throw Error('Resource escaped project: ' + relative)
        return name
    }
    source = source.replace(
        /import\s+([\w$]+)\s+from\s+(['"])((?:\.\.\/)+configs\/[^'"]+\.json)\2\s+with\s*\{\s*type:\s*['"]json['"]\s*\}\s*;?/g,
        (_, name, quote, relative) => {
            changed = true
            return `const ${name} = __lurukaJson(${JSON.stringify(target(relative))})\n`
        },
    )
    source = source.replace(
        /new URL\(\s*(['"`])((?:\.\.\/)+)(configs|web|data)\/([^'"`]*?)\1(\s*\+\s*[\w$.]+)?\s*,\s*import\.meta\.url\s*\)/g,
        (_, quote, parents, area, tail, suffix = '') => {
            if (target(parents + area + '/_') !== area + '/_') throw Error('Unexpected resource root')
            changed = true
            return `__lurukaUrl(${quote}${area}/${tail}${quote}${suffix})`
        },
    )
    if (/from\s+['"](?:\.\.\/)+configs\/[^'"]+\.json['"]/.test(source))
        throw Error('Unsupported JSON import in ' + filename)
    if (!changed) return undefined
    const helper = path.relative(path.dirname(filename), path.join(root, 'src/runtime-paths.js')).replaceAll('\\', '/')
    return `import { resourceUrl as __lurukaUrl, resourceJson as __lurukaJson } from ${JSON.stringify(helper.startsWith('.') ? helper : './' + helper)}\n${source}`
}
