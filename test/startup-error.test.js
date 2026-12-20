import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { reportStartupError } from '../src/startup-error.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const missing = (tables) => Object.assign(new Error('missing table'), { code: 'ENOENT', path: tables })
function streams(interactive) {
    const input = new PassThrough(),
        output = new PassThrough()
    input.isTTY = interactive
    let text = ''
    output.on('data', (chunk) => (text += chunk.toString()))
    return { input, output, text: () => text }
}

test('interactive startup failures show the table path and wait until Enter', async () => {
    const io = streams(true),
        tables = path.join(os.tmpdir(), 'missing-tables', 'Tables')
    let finished = false
    const waiting = reportStartupError(missing(tables), { tables, ...io }).then(() => (finished = true))
    await new Promise(setImmediate)
    assert.equal(finished, false)
    assert(io.text().includes(tables))
    assert(io.text().includes('LURUKAPS_TABLES'))
    assert(io.text().includes('Press Enter'))
    io.input.write('\n')
    await waiting
    assert.equal(finished, true)
    io.input.destroy()
    io.output.destroy()
})

test('noninteractive startup errors do not consume stdin or wait for a key', async () => {
    const io = streams(false),
        tables = path.join(os.tmpdir(), 'missing-tables', 'Tables')
    await reportStartupError(missing(tables), { tables, ...io })
    assert(io.text().includes('startup failed'))
    assert(!io.text().includes('Press Enter'))
    assert.equal(io.input.listenerCount('data'), 0)
    io.input.destroy()
    io.output.destroy()
})

test('interactive startup error waiting ends on EOF too', async () => {
    const io = streams(true)
    const waiting = reportStartupError(new Error('startup error'), io)
    io.input.end()
    await waiting
    io.output.destroy()
})

test('actual CLI reports missing directories and files without opening the configured database', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-startup-error-'))
    const tables = path.join(directory, 'Tables'),
        database = path.join(directory, 'must-not-be-created.sqlite')
    const env = { ...process.env, LURUKAPS_TABLES: tables, LURUKAPS_DB: database }
    try {
        for (const folderExists of [false, true]) {
            if (folderExists) fs.mkdirSync(tables)
            const child = spawnSync(process.execPath, ['src/main.js'], {
                cwd: root,
                env,
                encoding: 'utf8',
                timeout: 10000,
                windowsHide: true,
            })
            assert.equal(child.error, undefined)
            assert.equal(child.status, 1)
            assert(child.stderr.includes('startup failed'))
            assert(child.stderr.includes(tables))
            assert(child.stderr.includes('LURUKAPS_TABLES'))
            assert(!child.stderr.includes('Press Enter'))
            assert.equal(fs.existsSync(database), false)
            if (folderExists) assert.match(child.stderr, /ENOENT:[^\n]*\.json['"]/, child.stderr)
        }
    } finally {
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
