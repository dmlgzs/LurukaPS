import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { collectStartupGarbage, keepHeapReserved } from '../src/memory-pauses.js'

const bun = !!process.versions.bun

test('startup garbage is collected at once and live data is kept', () => {
    let garbage = Array.from({ length: 200000 }, (_, i) => ({ i, text: 'row ' + i }))
    const kept = garbage.slice(0, 10),
        ref = new WeakRef(garbage[100000])
    garbage = null
    const before = process.memoryUsage()
    collectStartupGarbage()
    assert.equal(kept[9].text, 'row 9')
    if (!bun) {
        const after = process.memoryUsage()
        assert(after.heapUsed < before.heapUsed - 4e6)
        // The space is handed back as well, not only marked as free.
        assert(after.heapTotal - after.heapUsed < 8e6, JSON.stringify([before, after]))
        assert(after.heapTotal < before.heapTotal - 4e6)
        void ref
    }
})

const module = (name) => new URL('../src/' + name, import.meta.url).href
const node = (...args) => {
    const { stdout, stderr, status } = spawnSync(process.execPath, args, { encoding: 'utf8' })
    assert.equal(status, 0, stderr)
    return stdout
}

test('the engine no longer schedules a compaction to shrink the heap', { skip: bun && 'V8 only' }, () => {
    const run = (first, late = '') => {
        const code = `
            import { collectStartupGarbage, keepHeapReserved } from ${JSON.stringify(module('memory-pauses.js'))}
            ${first}
            let rows = Array.from({ length: 400000 }, (_, i) => ({ i }))
            ${late}
            collectStartupGarbage()
            rows = rows.filter((_, i) => i % 3)
            const timer = setInterval(() => rows.push(...Array.from({ length: 2000 }, (_, i) => ({ i }))), 10)
            setTimeout(() => clearInterval(timer), 1500)`
        // Start from a short delay, so that the unchanged engine reacts within the test.
        const flags = ['--trace-memory-reducer', '--gc-memory-reducer-start-delay-ms=200']
        return /started GC|waiting for \d+ ms/.test(node(...flags, '--input-type=module', '-e', code))
    }
    assert.equal(run(''), true, 'the engine behaviour this module works around is gone; remove the workaround')
    assert.equal(run('keepHeapReserved()'), false)
    assert.equal(run('', 'keepHeapReserved()'), true, 'a late call works now; the import order no longer matters')
})

test('the program reserves its heap before anything was collected', { skip: bun && 'V8 only' }, () => {
    const watch = `
        import v8 from 'node:v8'
        import { syncBuiltinESMExports } from 'node:module'
        const profiler = new v8.GCProfiler(),
            set = v8.setFlagsFromString
        profiler.start()
        v8.setFlagsFromString = (flag) => {
            set(flag)
            if (flag.includes('memory-reducer')) console.log('collections before: ' + profiler.stop().statistics.length)
        }
        syncBuiltinESMExports()`
    const output = node(
        '--import',
        'data:text/javascript,' + encodeURIComponent(watch),
        fileURLToPath(module('main.js')),
        '--version',
    )
    assert.match(output, /collections before: 0\n/)
    // Static imports are loaded before the first statement of the program runs.
    const main = fs.readFileSync(fileURLToPath(module('main.js')), 'utf8')
    assert.deepEqual(
        [...main.matchAll(/^import .* from '(.*?)'/gm)].map((row) => row[1]),
        ['./memory-pauses.js', '../package.json'],
    )
})
