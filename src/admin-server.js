import http from 'node:http'
import fs from 'node:fs'
import { once } from 'node:events'
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import { AdminGM, AdminError, adminCommands } from './admin-gm.js'
import { CAPTURE_LIMIT } from './capture-file.js'
import { AdminAccounts, ACCOUNT_BACKUP_LIMIT } from './admin-accounts.js'
import { adminResourceTypes } from './admin-resources.js'
import { petGeneration } from './pet-generation-settings.js'
import { worldCollectionMultiplier } from './world-collection-multiplier-settings.js'

const assets = new Map([
    ['/gm/', ['index.html', 'text/html; charset=utf-8']],
    ['/gm/app.js', ['app.js', 'text/javascript; charset=utf-8']],
    ['/gm/style.css', ['style.css', 'text/css; charset=utf-8']],
    ...[
        'luruka-ai-hero-v2.webp',
        'luruka-ai-mascot-v2.webp',
        'starborn-female-avatar-v1.webp',
        'lurukaps-wordmark.svg',
        'menu-icons.svg',
    ].map((name) => ['/gm/assets/' + name, ['assets/' + name, name.endsWith('.svg') ? 'image/svg+xml' : 'image/webp']]),
])
export function validateAdminConfig(config) {
    if (!config.adminEnabled) return
    if (typeof config.adminKey !== 'string' || Buffer.byteLength(config.adminKey) < 32)
        throw Error('LURUKAPS_ADMIN_KEY must contain at least 32 UTF-8 bytes when admin is enabled')
    if (
        !Number.isInteger(config.adminPort) ||
        config.adminPort < 0 ||
        config.adminPort > 65535 ||
        typeof config.adminHost !== 'string' ||
        !config.adminHost.trim()
    )
        throw Error('Invalid admin listener')
}
async function jsonBody(req, limit = 8192) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? ''))
        throw new AdminError(415, '请使用 JSON 请求')
    let size = 0
    const chunks = []
    for await (const chunk of req) {
        size += chunk.length
        if (size > limit) throw new AdminError(413, '请求过大')
        chunks.push(chunk)
    }
    let result
    try {
        result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
        throw new AdminError(400, 'JSON 无效')
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new AdminError(400, '请求格式无效')
    return result
}
const digest = (value) => createHash('sha256').update(value).digest()
const pageNumber = (url) => {
    const page = Number(url.searchParams.get('page') ?? 1)
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) throw new AdminError(400, '页码无效')
    return page
}
export async function startAdminServer(config, dependencies, logger = console) {
    if (!config.adminEnabled) return null
    validateAdminConfig(config)
    const gm = new AdminGM({ ...dependencies, gmEnabled: config.gmEnabled ?? true, logger })
    const accounts = new AdminAccounts(gm)
    const sessions = new Map(),
        attempts = new Map(),
        keyHash = digest(config.adminKey)
    const server = http.createServer(async (req, res) => {
        const json = (status, body) => {
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify(body))
        }
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        )
        try {
            const authority = req.headers.host
            if (!authority || /[\s\\/@]/.test(authority)) throw new AdminError(400, 'Host 无效')
            const origin = `${req.socket.encrypted ? 'https' : 'http'}://${authority}`
            const url = new URL(req.url, origin)
            if (
                url.origin !== origin ||
                /%(?:2e|2f|5c)/i.test(req.url) ||
                req.url.includes('..') ||
                req.url.includes('\\')
            )
                throw new AdminError(400, '路径无效')
            if (['/', '/gm'].includes(url.pathname) && req.method === 'GET') {
                res.writeHead(302, { location: '/gm/' })
                res.end()
                return
            }
            const asset = assets.get(url.pathname)
            if (asset) {
                if (!['GET', 'HEAD'].includes(req.method)) throw new AdminError(405, '方法不支持')
                res.writeHead(200, { 'content-type': asset[1] })
                res.end(
                    req.method === 'HEAD' ? undefined : fs.readFileSync(new URL(`../web/${asset[0]}`, import.meta.url)),
                )
                return
            }
            if (!url.pathname.startsWith('/api/admin/')) throw new AdminError(404, '接口不存在')
            if (!['GET', 'POST'].includes(req.method)) throw new AdminError(405, '方法不支持')
            const now = Date.now()
            for (const [token, session] of sessions)
                if (now - session.used > 30 * 60 * 1000 || now - session.created > 12 * 60 * 60 * 1000)
                    sessions.delete(token)
            for (const [ip, entry] of attempts) if (now >= entry.until) attempts.delete(ip)
            if (req.method === 'POST' && req.headers.origin !== origin) throw new AdminError(403, '请求来源无效')
            if (url.pathname === '/api/admin/login' && req.method === 'POST') {
                const ip = req.socket.remoteAddress
                const attempt = attempts.get(ip) ?? { count: 0, until: now + 15 * 60 * 1000 }
                if (attempt.count >= 5) throw new AdminError(429, '登录尝试过多，请稍后再试')
                const body = await jsonBody(req)
                if (typeof body.key !== 'string' || !timingSafeEqual(digest(body.key), keyHash)) {
                    attempt.count++
                    if (attempts.size >= 4096) attempts.delete(attempts.keys().next().value)
                    attempts.set(ip, attempt)
                    throw new AdminError(401, '管理密钥不正确')
                }
                attempts.delete(ip)
                const token = randomBytes(32).toString('base64url'),
                    csrf = randomBytes(32).toString('base64url')
                if (sessions.size >= 256) sessions.delete(sessions.keys().next().value)
                sessions.set(token, { csrf, used: now, created: now })
                res.setHeader(
                    'Set-Cookie',
                    `lurukaps_admin=${token}; Path=/api/admin/; HttpOnly; SameSite=Strict${req.socket.encrypted ? '; Secure' : ''}`,
                )
                json(200, { csrf })
                return
            }
            const token = /(?:^|;\s*)lurukaps_admin=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1]
            const session = sessions.get(token)
            if (!session) throw new AdminError(401, '请先登录管理面板')
            if (req.method === 'POST' && req.headers['x-csrf-token'] !== session.csrf)
                throw new AdminError(403, '会话校验失败')
            session.used = now
            const write = (operation) =>
                dependencies.store.afterFlush(() => {
                    if (sessions.get(token) !== session) throw new AdminError(401, '请先登录管理面板')
                    return operation()
                })
            if (url.pathname === '/api/admin/pet-generation') {
                if (req.method === 'GET') {
                    json(200, petGeneration.get())
                    return
                }
                if (!gm.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
                const body = await jsonBody(req)
                json(200, await write(() => petGeneration.save(body)))
                return
            }
            if (url.pathname === '/api/admin/world-collection-multiplier') {
                if (req.method === 'GET') {
                    json(200, worldCollectionMultiplier.get())
                    return
                }
                if (!gm.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
                const body = await jsonBody(req)
                json(200, await write(() => worldCollectionMultiplier.save(body)))
                return
            }
            const accountRoute =
                /^\/api\/admin\/players\/([1-9]\d*)\/(profile|backup|pet-backup|pet-save|pet-rollback|tasks|task-preview|assets|asset-preview|edit-preview|restore-preview|copy-preview|account-commit)$/.exec(
                    url.pathname,
                )
            if (accountRoute) {
                const id = Number(accountRoute[1]),
                    action = accountRoute[2]
                if (req.method === 'GET' && action === 'pet-backup') {
                    json(200, accounts.petBackupInfo(id))
                    return
                }
                if (req.method === 'POST' && ['pet-save', 'pet-rollback'].includes(action)) {
                    const body = await jsonBody(req)
                    json(200, await write(() => accounts.savePetChange(id, body, token, action === 'pet-rollback')))
                    return
                }
                if (req.method === 'GET' && action === 'profile') {
                    json(200, accounts.profile(id))
                    return
                }
                if (req.method === 'GET' && action === 'tasks') {
                    const raw = url.searchParams.get('taskId'),
                        taskId = raw === null ? null : Number(raw)
                    if (taskId !== null && (!Number.isSafeInteger(taskId) || taskId < 1))
                        throw new AdminError(400, '任务ID无效')
                    json(
                        200,
                        accounts.taskList(
                            id,
                            {
                                query: url.searchParams.get('q') ?? '',
                                type: url.searchParams.get('type') ?? '',
                                status: url.searchParams.get('status') ?? '',
                                page: pageNumber(url),
                            },
                            taskId,
                        ),
                    )
                    return
                }
                if (req.method === 'GET' && action === 'assets') {
                    json(
                        200,
                        accounts.assetList(
                            id,
                            url.searchParams.get('kind') ?? 'items',
                            url.searchParams.get('q') ?? '',
                            pageNumber(url),
                            url.searchParams.get('key'),
                        ),
                    )
                    return
                }
                if (req.method === 'GET' && action === 'backup') {
                    const backup = accounts.backup(id)
                    res.setHeader(
                        'Content-Disposition',
                        `attachment; filename="lurukaps-player-${id}-${Date.now()}.json"`,
                    )
                    json(200, backup)
                    return
                }
                if (req.method === 'POST' && action === 'copy-preview') {
                    json(200, accounts.previewCopy(id, await jsonBody(req, 4096), token))
                    return
                }
                if (
                    req.method === 'POST' &&
                    ['task-preview', 'asset-preview', 'edit-preview', 'restore-preview', 'account-commit'].includes(
                        action,
                    )
                ) {
                    const body = await jsonBody(
                        req,
                        action === 'restore-preview'
                            ? ACCOUNT_BACKUP_LIMIT + 4096
                            : action === 'task-preview'
                              ? 128 * 1024
                              : action === 'asset-preview'
                                ? 64 * 1024
                                : 8192,
                    )
                    json(
                        200,
                        action === 'account-commit'
                            ? await write(() => accounts.commit(id, body, token))
                            : accounts.preview(
                                  id,
                                  action === 'edit-preview'
                                      ? 'edit'
                                      : action === 'asset-preview'
                                        ? 'asset'
                                        : action === 'task-preview'
                                          ? 'task'
                                          : 'restore',
                                  body,
                                  token,
                              ),
                    )
                    return
                }
                throw new AdminError(405, '方法不支持')
            }
            if (req.method === 'GET') {
                const query = url.searchParams.get('q') ?? ''
                if (query.length > 100) throw new AdminError(400, '搜索内容过长')
                switch (url.pathname) {
                    case '/api/admin/session':
                        json(200, { csrf: session.csrf })
                        return
                    case '/api/admin/overview':
                        json(200, gm.overview())
                        return
                    case '/api/admin/players':
                        json(200, gm.players(query, pageNumber(url), url.searchParams.get('online') === 'first'))
                        return
                    case '/api/admin/resource-categories':
                        json(200, gm.resourceMetadata())
                        return
                    case '/api/admin/pet-appearances': {
                        const id = Number(url.searchParams.get('id'))
                        if (!Number.isSafeInteger(id) || id < 1) throw new AdminError(400, '奇波ID无效')
                        json(200, gm.petAppearances(id))
                        return
                    }
                    case '/api/admin/resources': {
                        const type = Number(url.searchParams.get('type') ?? 0)
                        if (type !== 0 && !adminResourceTypes.includes(type)) throw new AdminError(400, '资源类别无效')
                        const category = url.searchParams.get('category') ?? ''
                        if (category.length > 80) throw new AdminError(400, '物品分类无效')
                        json(200, gm.resources(type, query, pageNumber(url), category))
                        return
                    }
                    case '/api/admin/teleports':
                        json(200, gm.teleports(query, pageNumber(url)))
                        return
                    case '/api/admin/mail-limits':
                        json(200, gm.mailLimits())
                        return
                    case '/api/admin/gift-codes':
                        json(200, gm.giftCodes(query, pageNumber(url)))
                        return
                    case '/api/admin/openings':
                        json(200, gm.openings(url.searchParams.get('kind') ?? 'activity'))
                        return
                    case '/api/admin/commands':
                        json(200, { items: adminCommands })
                        return
                    case '/api/admin/operations':
                        json(200, gm.records(pageNumber(url)))
                        return
                    default: {
                        const duel = /^\/api\/admin\/players\/([1-9]\d*)\/duel-hand$/.exec(url.pathname)
                        if (duel && Number.isSafeInteger(Number(duel[1]))) {
                            json(200, gm.duelHand(Number(duel[1])))
                            return
                        }
                        const match = /^\/api\/admin\/players\/([1-9]\d*)$/.exec(url.pathname)
                        if (match && Number.isSafeInteger(Number(match[1]))) {
                            json(200, gm.player(Number(match[1])))
                            return
                        }
                    }
                }
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/logout') {
                accounts.prune(token)
                sessions.delete(token)
                res.setHeader('Set-Cookie', 'lurukaps_admin=; Path=/api/admin/; HttpOnly; SameSite=Strict; Max-Age=0')
                json(200, { ok: true })
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/execute') {
                const body = await jsonBody(req)
                const result = await write(() => gm.execute(body))
                json(result.status, result.body)
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/ban') {
                const body = await jsonBody(req)
                json(200, await write(() => gm.setBan(body)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/opening') {
                const body = await jsonBody(req)
                json(200, await write(() => gm.saveOpening(body)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/maintenance') {
                const body = await jsonBody(req)
                json(200, await write(() => gm.setMaintenance(body)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/kick') {
                const body = await jsonBody(req)
                json(200, await write(() => gm.kick(body)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/gift-code') {
                const body = await jsonBody(req, 64 * 1024)
                json(200, await write(() => gm.saveGiftCode(body)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/capture-preview') {
                json(200, accounts.previewCapture(await jsonBody(req, CAPTURE_LIMIT), token))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/capture-commit') {
                const body = await jsonBody(req)
                json(200, await write(() => accounts.commit(0, body, token)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/mail-all') {
                json(200, await gm.sendMailToAll(await jsonBody(req, 64 * 1024)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/give-many') {
                json(200, await gm.giveToMany(await jsonBody(req, 16 * 1024)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/kick-many') {
                const body = await jsonBody(req, 16 * 1024)
                json(200, await write(() => gm.kickMany(body)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/activity-reset-all') {
                json(200, await gm.resetActivityForAll(await jsonBody(req)))
                return
            }
            if (req.method === 'POST' && url.pathname === '/api/admin/mail') {
                const body = await jsonBody(req, 64 * 1024)
                const result = await write(() => gm.sendMail(body))
                json(result.status, result.body)
                return
            }
            throw new AdminError(404, '接口不存在')
        } catch (error) {
            const status = error.status ?? (Number.isInteger(error.code) ? 400 : 500)
            if (status === 500) logger.warn('Admin request failed: ' + error.message)
            if (!res.headersSent)
                json(status, {
                    message: status === 500 ? '管理服务暂时不可用' : error.message,
                    ...(Number.isInteger(error.code) ? { gameErrorCode: error.code } : {}),
                })
            else res.end()
        }
    })
    server.requestTimeout = 10000
    server.headersTimeout = 10000
    server.listen(config.adminPort, config.adminHost)
    await once(server, 'listening')
    return {
        server,
        gm,
        accounts,
        close: () =>
            new Promise((resolve) => {
                gm.closing = true
                sessions.clear()
                accounts.previews.clear()
                server.close(resolve)
                server.closeIdleConnections()
            }),
    }
}
