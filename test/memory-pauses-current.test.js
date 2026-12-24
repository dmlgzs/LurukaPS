import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import test from 'node:test'
import { collectStartupGarbage, keepHeapReserved } from '../src/memory-pauses.js'

const bun = !!process.versions.bun

test('startup garbage is collected at once and live data is kept', () => {
    let garbage = Array.from({ length: 200000 }, (_, i) => ({ i, text: 'row ' + i }))
    const kept = garbage.slice(0, 10),
        ref = new WeakRef(garbage[100000])
    garbage = null
    const before = process.memoryUsage().heapUsed
    collectStartupGarbage()
    assert.equal(kept[9].text, 'row 9')
    if (!bun) {
        assert(process.memoryUsage().heapUsed < before - 4e6)
        void ref
    }
})

test('the engine no longer schedules a compaction to shrink the heap', { skip: bun && 'V8 only' }, () => {
    const run = (setup) => {
        const code = `
            import { collectStartupGarbage, keepHeapReserved } from ${JSON.stringify(new URL('../src/memory-pauses.js', import.meta.url).href)}
            ${setup}
            let rows = Array.from({ length: 400000 }, (_, i) => ({ i }))
            collectStartupGarbage()
            rows = rows.filter((_, i) => i % 3)
            const timer = setInterval(() => rows.push(...Array.from({ length: 2000 }, (_, i) => ({ i }))), 10)
            setTimeout(() => clearInterval(timer), 1500)`
        const { stdout, status } = spawnSync(
            process.execPath,
            // Start from a short delay, so that the unchanged engine reacts within the test.
            ['--trace-memory-reducer', '--gc-memory-reducer-start-delay-ms=200', '--input-type=module', '-e', code],
            { encoding: 'utf8' },
        )
        assert.equal(status, 0)
        return /waiting for \d+ ms/.test(stdout)
    }
    assert.equal(run(''), true, 'the engine behaviour this module works around is gone; remove the workaround')
    assert.equal(run('keepHeapReserved()'), false)
})

test('the program reserves its heap before loading the server', () => {
    keepHeapReserved()
    const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8')
    assert(main.indexOf('keepHeapReserved()') > 0)
    assert(main.indexOf('keepHeapReserved()') < main.indexOf("import('./server.js')"))
})
