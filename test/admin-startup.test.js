import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { configuration } from '../src/config.js'

test('CLI config enables admin with fresh random credentials, supports fixed key and explicit opt-out', () => {
    const names = ['LURUKAPS_ADMIN_ENABLED', 'AZUR_ADMIN_ENABLED', 'LURUKAPS_ADMIN_KEY', 'AZUR_ADMIN_KEY']
    const previous = new Map(names.map((name) => [name, process.env[name]]))
    try {
        for (const name of names) delete process.env[name]
        const first = configuration({ adminByDefault: true }),
            second = configuration({ adminByDefault: true })
        assert.equal(first.adminEnabled, true)
        assert.equal(first.adminHost, '127.0.0.1')
        assert.equal(first.adminPort, 20003)
        assert.equal(first.adminKeyGenerated, true)
        assert.match(first.adminKey, /^[A-Za-z0-9_-]{43}$/)
        assert.notEqual(first.adminKey, second.adminKey)
        assert.equal(
            configuration().adminEnabled,
            false,
            'Embedded callers do not acquire a management port implicitly',
        )

        process.env.LURUKAPS_ADMIN_KEY = 'fixed-test-only-management-key-32-bytes-minimum'
        const fixed = configuration({ adminByDefault: true })
        assert.equal(fixed.adminKey, process.env.LURUKAPS_ADMIN_KEY)
        assert.equal(fixed.adminKeyGenerated, false)

        process.env.AZUR_ADMIN_ENABLED = '1'
        process.env.LURUKAPS_ADMIN_ENABLED = '0'
        assert.equal(configuration({ adminByDefault: true }).adminEnabled, false)
    } finally {
        for (const [name, value] of previous) {
            if (value === undefined) delete process.env[name]
            else process.env[name] = value
        }
    }
})

test('actual CLI prints the default panel URL and generated key, which authenticates successfully', async () => {
    const env = {
        ...process.env,
        LURUKAPS_DB: ':memory:',
        LURUKAPS_HOST: '127.0.0.1',
        LURUKAPS_GAME_PORT: '0',
        LURUKAPS_HTTP_PORT: '0',
        LURUKAPS_ADMIN_HOST: '127.0.0.1',
        LURUKAPS_ADMIN_PORT: '0',
        LURUKAPS_DIAGNOSTICS_FILE: '',
        LURUKAPS_REWARD_SOURCE_LOG: '',
    }
    for (const name of ['LURUKAPS_ADMIN_ENABLED', 'AZUR_ADMIN_ENABLED', 'LURUKAPS_ADMIN_KEY', 'AZUR_ADMIN_KEY'])
        delete env[name]
    const child = spawn(process.execPath, ['src/main.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stderr.resume()
    try {
        const { url, key } = await new Promise((resolve, reject) => {
            let output = ''
            const timer = setTimeout(() => finish(Error('CLI did not report the GM panel within 10 seconds')), 10000)
            function finish(error, result) {
                clearTimeout(timer)
                child.stdout.off('data', data)
                child.off('error', failed)
                child.off('exit', exited)
                if (error) reject(error)
                else resolve(result)
            }
            function data(chunk) {
                output = (output + chunk.toString()).slice(-16384)
                const url = /^GM panel: (http:\/\/127\.0\.0\.1:\d+\/gm\/)\r?$/m.exec(output)?.[1]
                const key = /^GM login key: ([A-Za-z0-9_-]{43})\r?$/m.exec(output)?.[1]
                if (url && key && output.includes('GM key: generated for this start;')) finish(null, { url, key })
            }
            function failed() {
                finish(Error('Could not start the CLI fixture'))
            }
            function exited(code) {
                finish(Error('CLI fixture exited before startup output: ' + code))
            }
            child.stdout.on('data', data)
            child.once('error', failed)
            child.once('exit', exited)
        })
        const endpoint = new URL('/api/admin/login', url)
        const payload = JSON.stringify({ key })
        const result = await new Promise((resolve, reject) => {
            const request = http.request(
                endpoint,
                {
                    method: 'POST',
                    headers: {
                        origin: endpoint.origin,
                        'content-type': 'application/json',
                        'content-length': Buffer.byteLength(payload),
                    },
                },
                (response) => {
                    let body = ''
                    response.setEncoding('utf8')
                    response.on('data', (chunk) => {
                        body += chunk
                    })
                    response.on('end', () => {
                        try {
                            resolve({
                                status: response.statusCode,
                                cookie: response.headers['set-cookie'],
                                body: JSON.parse(body),
                            })
                        } catch (error) {
                            reject(error)
                        }
                    })
                    response.on('error', reject)
                },
            )
            request.on('error', reject)
            request.setTimeout(5000, () => request.destroy(Error('CLI login request timed out')))
            request.end(payload)
        })
        assert.equal(result.status, 200)
        assert.match(result.body.csrf, /^[A-Za-z0-9_-]+$/)
        assert(result.cookie?.some((cookie) => cookie.includes('lurukaps_admin=')))
        assert(!JSON.stringify(result.body).includes(key), 'The console key must not appear in HTTP responses')
    } finally {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
            const closed = once(child, 'close')
            child.kill()
            await closed
        }
    }
})
