import { createGMRunner } from './handlers/gm.js'
import { createHash, randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { syncBattle } from './battle.js'
import { applyMountUnlocks, ownedMountSaddles } from './mounts.js'
import { petView } from './roster-draft.js'
import { adminResourceRows, adminResourceTypeInfo, adminResourceTypes } from './admin-resources.js'
import { gmPetAppearanceOptions } from './gm-pet-appearance.js'
import { adminDuelHand, adminTeleportRows } from './admin-points.js'
import { banNotice, kickNotice } from './account-bans.js'
import { adminMailLimits, appendAdminMail, parseAdminMail } from './admin-mail.js'
import { maintenanceNotice } from './maintenance.js'
import { AdminActivities } from './admin-activities.js'
import { liveAttributeEditReason } from './admin-live-edits.js'
import { openingKinds, openingList, parseOpening } from './admin-openings.js'
import { giftCodeLevelLimit, giftCodeView, parseGiftCode } from './admin-gift-codes.js'

export const adminCommands = [
    ['item', '发放物品', ['id', '数量'], ['additem'], false, true],
    ['give', '按奖励类型发放', ['类型', 'id', '数量', '可选 奇波特殊类型'], [], false, true],
    ['gold', '添加尤尼', ['数量'], [], false, true],
    ['diamond', '添加秘虹晶', ['数量'], [], false, true],
    ['giveall', '补齐全部物品与灵子', [], [], true],
    ['giveallgifts', '补齐角色礼物与家具', [], [], true],
    ['giveallheroes', '补齐永久角色', [], ['allheroes'], true],
    ['giveallpets', '补齐永久奇波', [], ['allpets'], true],
    ['unlockallsaddles', '补齐骑鞍', [], ['allsaddles'], true],
    ['level', '设置玩家等级', ['等级']],
    ['monthcard', '本地模拟月卡', ['份数']],
    ['statboost', '战斗加成（当前连接有效）', ['on|off']],
    ['catchalways', '必定捕捉（当前连接有效）', ['on|off']],
    ['heal', '治疗已拥有角色', []],
    ['duelsp', '对决充能（仅本场有效）', ['对决奇波']],
    ['finishwait', '立即完成家园等待', ['可选 all|hatch|production|farm']],
    ['tp', '传送到指定地点', ['出生点id'], ['teleport']],
    ['acceptall', '接取可接非主线任务', ['可选 dev'], [], true],
    ['cleardevtasks', '清除开发测试任务', [], [], true],
    ['taskgoal', '仅完成当前第一个未完成目标', [], [], true],
    ['unlockmaps', '解锁地图与传送点', [], [], true],
    ['unlockpoints', '解锁当前传送点', [], ['allpoints'], true],
    ['help', '查看命令说明', []],
].map(([name, label, args, aliases = [], confirm = false, offline = false]) => ({
    name,
    label,
    args,
    aliases,
    confirm,
    offline,
}))

const MAX_CHOSEN = 500 // Players one bulk request may name.
const MAX_BAN_HOURS = 87600
const MAX_MAINTENANCE_MINUTES = 43200
// Shown to the player by the client's own prompt.
const KICK_REASON = '管理员已将您移出游戏，您可以重新登录'
// Last second a JavaScript Date can represent.
const MAX_DATE = 8.64e12

export class AdminError extends Error {
    constructor(status, message) {
        super(message)
        this.status = status
    }
}
export function parseAdminCommand(command, args) {
    if (
        typeof command !== 'string' ||
        command.length > 512 ||
        !Array.isArray(args) ||
        args.length > 8 ||
        args.some((value) => typeof value !== 'string' || value.length > 128 || /\s/.test(value))
    )
        throw new AdminError(400, '命令或参数格式无效')
    const name = command.toLowerCase().replace(/^\//, '')
    const definition = adminCommands.find((entry) => entry.name === name || entry.aliases.includes(name))
    if (!definition) throw new AdminError(400, '不支持的 GM 命令')
    return { name: definition.name, args, definition }
}

export class AdminGM {
    constructor({ logger = console, ...dependencies }) {
        // game, store, protocol, runtime, connection, deliver, expel, expelAll, openingsChanged and gmEnabled.
        Object.assign(this, dependencies, { logger })
        const { store, gmEnabled } = dependencies
        this.runner = createGMRunner({ enabled: gmEnabled })
        store.db.exec(`CREATE TABLE IF NOT EXISTS admin_operations (
            id INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
            player_id INTEGER NOT NULL, mode TEXT NOT NULL, command TEXT NOT NULL, args TEXT NOT NULL,
            created_at INTEGER NOT NULL, status INTEGER NOT NULL, result TEXT NOT NULL CHECK(json_valid(result))
        )`)
        // Progress of a change to all players, such as a mail. Each row commits with
        // that player's change, so a repeated request only reaches those still missing.
        store.db.exec(`CREATE TABLE IF NOT EXISTS admin_mail_deliveries (
            request_id TEXT NOT NULL, player_id INTEGER NOT NULL, digest TEXT NOT NULL,
            PRIMARY KEY(request_id, player_id)
        ) WITHOUT ROWID`)
        this.broadcast = null
        this.closing = false
        this.find = store.db.prepare('SELECT * FROM admin_operations WHERE request_id=?')
        this.insert = store.db.prepare(`INSERT INTO admin_operations
            (request_id,fingerprint,player_id,mode,command,args,created_at,status,result) VALUES (?,?,?,?,?,?,?,?,?)`)
        this.update = store.db.prepare('UPDATE admin_operations SET result=? WHERE request_id=?')
    }
    online(id) {
        return !!this.connection(id)
    }
    player(id) {
        if (!this.store.hasPlayer(id)) throw new AdminError(404, '玩家不存在')
        return this.store.read(id, (state) => {
            const basic = state.player.basic_info
            return {
                id,
                name: Buffer.from(basic.name ?? '', 'base64').toString('utf8'),
                level: basic.lv,
                online: this.online(id),
                ban: this.game.bans?.active(id, this.game.clock()) ?? null,
                mapId: state.world?.map_id,
                gold: basic.gold ?? 0,
                diamond: basic.diamond ?? 0,
                heroes: state.player.heros_info.heros.filter((hero) => !hero.trail).length,
                pets: state.pets?.length ?? 0,
                essences: state.player.soulessence_infos.soulessences.length,
            }
        })
    }
    players(query, page, onlineFirst = false) {
        const search = query.toLocaleLowerCase()
        const rows = this.store.db
            .prepare('SELECT account_id FROM players ORDER BY account_id')
            .all()
            .map(({ account_id }) => this.player(account_id))
            .filter((row) => String(row.id).includes(search) || row.name.toLocaleLowerCase().includes(search))
        if (onlineFirst) rows.sort((a, b) => b.online - a.online)
        return { items: rows.slice((page - 1) * 20, page * 20), total: rows.length, page }
    }
    overview() {
        const ids = this.store.db.prepare('SELECT account_id FROM players').all()
        return {
            version: this.protocol.clientVersion,
            startedAt: this.runtime.startedAt,
            uptime: Math.max(0, Math.floor((Date.now() - Date.parse(this.runtime.startedAt)) / 1000)),
            players: ids.length,
            online: ids.filter(({ account_id }) => this.online(account_id)).length,
            gmEnabled: this.gmEnabled,
            maintenance: this.game.maintenance?.active(this.game.clock()) ?? null,
        }
    }
    resourceMetadata() {
        if (this.resourceMeta) return this.resourceMeta
        const tables = this.game.tables
        const bags = new Map(tables.get('common_item_bag_type').map((row) => [row.id, row]))
        const tabs = new Map(tables.get('common_tab').map((row) => [row.id, row]))
        const items = tables.get('common_item')
        const name = (row) => {
            if (typeof row?.name !== 'string' || !row.name.trim()) throw new AdminError(503, '当前物品分类配置缺少名称')
            return row.name.trim()
        }
        // Current bagConst.subTab.All = 201. It means all items in the bag,
        // rather than filtering records whose stored subType happens to be201.
        const allSubTab = 201
        this.resourceFilters = new Map([['', () => true]])
        const itemCategories = [{ id: '', name: '全部物品' }]
        const present = new Set(items.map((row) => row.bagType))
        for (const bag of [...bags.values()]
            .filter((row) => row.show === 1 && present.has(row.id))
            .sort((a, b) => a.order - b.order)) {
            const label = name(bag),
                id = 'bag:' + bag.id
            itemCategories.push({ id, name: label })
            this.resourceFilters.set(id, (row) => row.bagType === bag.id)
            for (const subType of String(bag.subType || '')
                .split('|')
                .filter(Boolean)
                .map(Number)) {
                if (subType === allSubTab) continue
                const subName = name(tabs.get(subType))
                if (!items.some((row) => row.bagType === bag.id && row.subType === subType)) continue
                const subId = `sub:${bag.id}:${subType}`
                itemCategories.push({ id: subId, name: label + ' / ' + subName })
                this.resourceFilters.set(subId, (row) => row.bagType === bag.id && row.subType === subType)
            }
        }
        if (present.has(0)) {
            itemCategories.push({ id: 'bag:0', name: '未分类' })
            this.resourceFilters.set('bag:0', (row) => row.bagType === 0)
        }
        for (const item of items) {
            if (
                !Number.isInteger(item.bagType) ||
                item.bagType < 0 ||
                !Number.isInteger(item.subType) ||
                item.subType < 0
            )
                throw new AdminError(503, '物品分类字段缺失或损坏')
            if (item.bagType && !bags.has(item.bagType)) throw new AdminError(503, '物品引用的背包分类缺失')
            if (item.subType && !tabs.has(item.subType)) throw new AdminError(503, '物品引用的子分类缺失')
        }
        this.resourceBagName = (item) =>
            item.bagType
                ? name(bags.get(item.bagType)) +
                  (item.subType && item.subType !== allSubTab ? ' / ' + name(tabs.get(item.subType)) : '')
                : '未分类'
        this.resourceMeta = {
            types: adminResourceTypeInfo(tables),
            itemCategories,
        }
        return this.resourceMeta
    }
    petAppearances(id) {
        return { petId: id, items: gmPetAppearanceOptions(this.game.tables, id) }
    }
    resourceRows(type) {
        this.catalogue ??= new Map()
        if (!this.catalogue.has(type)) {
            const { tables } = this.game,
                rows = adminResourceRows(tables, type)
            // Bag tabs of common items come from the current client tables.
            if (type === 3)
                for (const row of rows) {
                    const item = tables.find('common_item', row.id)
                    Object.assign(row, {
                        categoryName: this.resourceBagName(item),
                        bagType: item.bagType,
                        subType: item.subType,
                    })
                }
            this.catalogue.set(type, rows)
        }
        return this.catalogue.get(type)
    }
    resources(type, query, page, category = '') {
        this.resourceMetadata()
        if (category && type !== 3) throw new AdminError(400, '物品分类仅适用于物品资源')
        const filter = this.resourceFilters.get(category)
        if (!filter) throw new AdminError(400, '当前物品分类不存在')
        const catalogue = (type ? [type] : adminResourceTypes).flatMap((kind) => this.resourceRows(kind))
        const search = query.toLocaleLowerCase()
        const rows = catalogue.filter(
            (row) =>
                (!type || row.type === type) &&
                (!category || filter(row)) &&
                (String(row.id).includes(search) || row.name.toLocaleLowerCase().includes(search)),
        )
        return { items: rows.slice((page - 1) * 30, page * 30), total: rows.length, page }
    }
    teleports(query, page) {
        this.teleportRows ??= adminTeleportRows(this.game.tables)
        const search = query.trim().toLocaleLowerCase()
        const rows = this.teleportRows.filter((row) =>
            [String(row.id), row.name, row.map].some((text) => text.toLocaleLowerCase().includes(search)),
        )
        return { items: rows.slice((page - 1) * 30, page * 30), total: rows.length, page }
    }
    duelHand(id) {
        this.player(id)
        const { tables } = this.game
        return this.store.read(id, (state) =>
            adminDuelHand(state, (petId) => tables.find('pet', petId)?.name || `奇波 ${petId}`),
        )
    }
    records(page) {
        return {
            items: this.store.db
                .prepare('SELECT * FROM admin_operations ORDER BY id DESC LIMIT 20 OFFSET ?')
                .all((page - 1) * 20)
                .map(({ fingerprint, ...row }) => ({
                    ...row,
                    args: JSON.parse(row.args),
                    result: JSON.parse(row.result),
                })),
            total: this.store.db.prepare('SELECT count(*) AS n FROM admin_operations').get().n,
            page,
        }
    }
    execute(input) {
        const { name, args, definition } = parseAdminCommand(input.command, input.args)
        return this.perform(input, {
            name,
            args,
            fingerprint: [name, args],
            check: (live) => {
                if (
                    !live &&
                    (!definition.offline || (name === 'give' && !adminResourceTypes.includes(Number(args[0]))))
                )
                    throw new AdminError(409, '该操作需要玩家在线；离线仅支持面板资源列表中的类型')
            },
            message: (output) => {
                const packet = output.find((value) => value.id === this.protocol.byName.get('CSProtoGMCommandsSync').id)
                const result = packet && this.protocol.decode(this.protocol.byId.get(packet.id).rsp, packet.payload)
                return result ? Buffer.from(result.result, 'base64').toString('utf8') : '执行成功'
            },
            ...this.commandWriter(input.playerId, name, args),
        })
    }
    commandWriter(playerId, name, args) {
        const request = {
            command: Buffer.from(name).toString('base64'),
            args: args.map((value) => Buffer.from(value).toString('base64')),
        }
        const entry = this.protocol.byName.get('CSProtoGMCommand')
        return {
            online: (live) =>
                this.game.dispatch(live.session, {
                    id: entry.id,
                    seq: 0,
                    payload: this.protocol.encode(entry.req, request),
                }),
            offline: () =>
                this.store.transact(playerId, entry.id, (state) => {
                    const output = []
                    const push = (key, data) => output.push(this.game.packet(key, data))
                    const context = {
                        id: playerId,
                        state,
                        tables: this.game.tables,
                        now: this.game.clock(),
                        push,
                        pushBefore: push,
                    }
                    const type = name === 'give' ? Number(args[0]) : 0
                    const petCount = type === 5 ? petView(state).length : 0
                    const saddles = type === 25 ? [...ownedMountSaddles(this.game.tables, state)] : undefined
                    this.runner.run(context, [request])
                    if (type === 5 || type === 25)
                        applyMountUnlocks(
                            this.game.tables,
                            state,
                            type === 5 ? petView(state).slice(petCount) : [],
                            saddles,
                        )
                    // Persist derived owned-actor vitals without running any online observers.
                    if (type === 1 || type === 5) syncBattle(context)
                    return output
                }),
        }
    }
    // The players ticked in the panel, in a fixed order so that a retry matches.
    chosenPlayers(ids) {
        if (
            !Array.isArray(ids) ||
            !ids.length ||
            ids.length > MAX_CHOSEN ||
            new Set(ids).size !== ids.length ||
            !ids.every((id) => Number.isSafeInteger(id) && id > 0)
        )
            throw new AdminError(400, `请选择 1 至 ${MAX_CHOSEN} 位玩家`)
        const missing = ids.filter((id) => !this.store.hasPlayer(id))
        if (missing.length) throw new AdminError(404, `玩家不存在：UID ${missing.join('、')}`)
        return [...ids].sort((a, b) => a - b)
    }
    async giveToMany({ requestId, playerIds, args: input }) {
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId))
            throw new AdminError(400, '请求 ID 无效')
        const { args } = parseAdminCommand('give', input),
            ids = this.chosenPlayers(playerIds)
        this.resourceMetadata()
        const row = this.resource(Number(args[0]), Number(args[1]))
        if (!row || args.length < 3) throw new AdminError(400, '资源或数量无效，或不在面板资源列表中')
        return this.applyToAll({
            requestId,
            playerIds: ids,
            command: 'give-many',
            args: [ids.join('、'), ...args],
            fingerprint: ['give-many', ids, args],
            writer: (id) => this.commandWriter(id, 'give', args),
            message: ({ sent, total, pushed }) =>
                `「${row.name}」× ${args[2]} 已发放给 ${sent} / ${total} 位玩家，其中 ${pushed} 位在线并已收到推送`,
        })
    }
    mailLimits() {
        return adminMailLimits(this.game.tables)
    }
    parseMail(input) {
        this.resourceMetadata()
        return parseAdminMail(this.game.tables, input, (type, id) => this.resource(type, id))
    }
    resource(type, id) {
        return adminResourceTypes.includes(type) ? this.resourceRows(type).find((row) => row.id === id) : undefined
    }
    mailWriter(playerId, mail) {
        const { tables } = this.game
        return {
            online: (live) =>
                this.game.dispatchAdminEdit(live.session, (context) => {
                    const saved = appendAdminMail(tables, context.state, this.store, mail, context.now)
                    context.push('CSProtoMailSync', { mails: saved })
                }),
            offline: () =>
                this.store.transact(playerId, 0, (state) => {
                    appendAdminMail(tables, state, this.store, mail, this.game.clock())
                    return []
                }),
        }
    }
    sendMail(input) {
        const mail = this.parseMail(input.mail)
        return this.perform(input, {
            name: 'mail',
            args: [JSON.stringify(mail)],
            fingerprint: ['mail', mail],
            message: () =>
                `邮件「${mail.title}」已发送${mail.rewards.length ? `，附件 ${mail.rewards.length} 种` : ''}`,
            ...this.mailWriter(input.playerId, mail),
        })
    }
    // `playerIds` limits the mail to the players ticked in the panel.
    async sendMailToAll({ requestId, playerIds, mail: input }) {
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId))
            throw new AdminError(400, '请求 ID 无效')
        const mail = this.parseMail(input),
            ids = playerIds === undefined ? undefined : this.chosenPlayers(playerIds)
        return this.applyToAll({
            requestId,
            playerIds: ids,
            command: ids ? 'mail-many' : 'mail-all',
            args: [...(ids ? [ids.join('、')] : []), JSON.stringify(mail)],
            fingerprint: ids ? ['mail-many', ids, mail] : ['mail-all', mail],
            writer: (id) => this.mailWriter(id, mail),
            message: ({ sent, total, pushed }) =>
                `邮件「${mail.title}」已发送给 ${sent} / ${total} 位玩家，其中 ${pushed} 位在线并已收到推送`,
        })
    }
    // Players without any progress in the activity are left alone.
    async resetActivityForAll({ requestId, id }) {
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId) || !Number.isSafeInteger(id))
            throw new AdminError(400, '活动或请求 ID 无效')
        const editor = (this.activityEditor ??= new AdminActivities(this)),
            row = editor.rows().find((activity) => activity.id === id)
        if (!row) throw new AdminError(404, '该活动没有可重置的进度')
        return this.applyToAll({
            requestId,
            command: 'activity-reset-all',
            args: [String(id)],
            fingerprint: ['activity-reset-all', id],
            wanted: (playerId) => this.store.read(playerId, (state) => editor.started(state, row)),
            writer: (playerId) => ({
                online: (live) => {
                    if (!editor.resettableOnline(row)) throw new AdminError(409, '玩家在线，需离线后重置')
                    return this.game.dispatchAdminEdit(live.session, (context) => {
                        const reason = liveAttributeEditReason(this, context.state, '活动进度')
                        if (reason) throw new AdminError(409, reason)
                        editor.reset(context.state, row)
                        editor.publish(context, row)
                    })
                },
                offline: () =>
                    this.store.transact(playerId, 0, (state) => {
                        editor.reset(state, row)
                        return []
                    }),
            }),
            message: ({ sent, pushed }) =>
                `活动「${row.name}」（ID ${id}）的进度已重置，共 ${sent} 位玩家，其中 ${pushed} 位在线`,
        })
    }
    // Runs one change for every player, or for `playerIds` only, one at a time.
    // `wanted` may leave some out. Each write commits with its own mark, so repeating the request after
    // an interruption only reaches the players still missing.
    async applyToAll({ requestId, fingerprint: content, ...job }) {
        const fingerprint = JSON.stringify(content)
        const conflict = () => new AdminError(409, '请求 ID 已用于其他操作')
        const previous = this.find.get(requestId)
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw conflict()
            return { ...JSON.parse(previous.result), repeated: true }
        }
        if (!this.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
        if (this.broadcast) {
            // A retry after a lost response joins the run that is still going.
            if (this.broadcast.requestId !== requestId)
                throw new AdminError(409, '另一项全服操作正在进行，请等它完成后再试')
            if (this.broadcast.fingerprint !== fingerprint) throw conflict()
            return this.broadcast.result
        }
        const digest = createHash('sha256').update(fingerprint).digest('hex')
        const started = this.store.db
            .prepare('SELECT digest FROM admin_mail_deliveries WHERE request_id=? LIMIT 1')
            .get(requestId)
        if (started && started.digest !== digest) throw conflict()
        const result = this.runForAll(requestId, fingerprint, digest, job)
        this.broadcast = { requestId, fingerprint, result }
        try {
            return await result
        } finally {
            this.broadcast = null
        }
    }
    async runForAll(requestId, fingerprint, digest, { playerIds, command, args, wanted, writer: write, message }) {
        const { db } = this.store,
            mode = playerIds ? 'many' : 'all'
        const ids =
            playerIds ??
            db
                .prepare('SELECT account_id FROM players ORDER BY account_id')
                .all()
                .map((row) => row.account_id)
        const delivered = db.prepare('SELECT 1 FROM admin_mail_deliveries WHERE request_id=? AND player_id=?'),
            mark = db.prepare('INSERT INTO admin_mail_deliveries (request_id,player_id,digest) VALUES (?,?,?)')
        const failures = []
        let sent = 0,
            pushed = 0
        for (const id of ids) {
            // Let game traffic run between players.
            await nextTurn()
            if (this.closing) throw new AdminError(503, '服务端正在关闭，重启后可重试以处理其余玩家')
            try {
                const done = await this.store.afterFlush(() => {
                    if (delivered.get(requestId, id)) return true
                    if (wanted && !wanted(id)) return false
                    const live = this.connection(id),
                        writer = write(id)
                    const packets = this.store.withCommitHook(
                        id,
                        () => mark.run(requestId, id, digest),
                        () => (live ? writer.online(live) : writer.offline()),
                    )
                    if (live && this.push(live, packets)) pushed++
                    return true
                })
                if (done) sent++
            } catch (error) {
                // The change is saved once its marker is; only the live push failed.
                if (delivered.get(requestId, id)) {
                    sent++
                    continue
                }
                const known = !!error.status || Number.isInteger(error.code)
                if (!known) this.logger.warn(`Administrative ${command} for ${id} failed: ${error.message}`)
                failures.push({ id, reason: known ? error.message : '存档写入失败，请检查服务端日志' })
            }
        }
        const shown = failures.slice(0, 20).map(({ id, reason }) => `UID ${id}：${reason}`)
        if (failures.length > shown.length) shown.push(`其余 ${failures.length - shown.length} 位从略`)
        const body = {
            requestId,
            playerId: 0,
            mode,
            persisted: sent > 0 || !failures.length,
            sync: 'broadcast',
            total: ids.length,
            sent,
            failed: failures.length,
            message: [
                message({ sent, pushed, total: ids.length }),
                ...(failures.length ? [`未完成 ${failures.length} 位：`, ...shown] : []),
            ].join('\n'),
        }
        db.transaction(() => {
            this.insert.run(
                requestId,
                fingerprint,
                0,
                mode,
                command,
                JSON.stringify(args),
                Date.now(),
                200,
                JSON.stringify(body),
            )
            db.prepare('DELETE FROM admin_mail_deliveries WHERE request_id=?').run(requestId)
        })()
        return body
    }
    giftCodes(query, page) {
        this.resourceMetadata()
        const search = query.trim().toLocaleLowerCase(),
            now = this.game.clock()
        const { managed } = this.game.giftCodes
        const rows = managed
            .list()
            .filter((row) => [row.code, row.mail.title].some((text) => text.toLocaleLowerCase().includes(search)))
            .reverse()
        return {
            items: rows
                .slice((page - 1) * 20, page * 20)
                .map((row) => giftCodeView(row, now, managed.redeemed(row.id), (type, id) => this.resource(type, id))),
            total: rows.length,
            page,
            maxLevel: giftCodeLevelLimit(this.game.tables),
        }
    }
    // Without an id the code is new. With one, `giftCode` replaces its settings
    // and `enabled` alone switches it on or off.
    saveGiftCode({ requestId, id, revision, enabled, giftCode: input }) {
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId))
            throw new AdminError(400, '请求 ID 无效')
        const toggle = input === undefined
        if (
            (id === undefined) !== (revision === undefined) ||
            (id !== undefined && (typeof id !== 'string' || !Number.isSafeInteger(revision))) ||
            (toggle ? id === undefined || typeof enabled !== 'boolean' : enabled !== undefined)
        )
            throw new AdminError(400, '兑换码操作无效')
        const definition = toggle ? null : parseGiftCode(this.game.tables, input, (mail) => this.parseMail(mail))
        const command = toggle
            ? enabled
                ? 'gift-code-enable'
                : 'gift-code-disable'
            : id === undefined
              ? 'gift-code-add'
              : 'gift-code-edit'
        const fingerprint = JSON.stringify([command, id ?? null, revision ?? null, definition])
        const previous = this.find.get(requestId)
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new AdminError(409, '请求 ID 已用于其他操作')
            return { ...JSON.parse(previous.result), repeated: true }
        }
        if (!this.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
        const { managed, byCode } = this.game.giftCodes,
            now = this.game.clock()
        let row
        if (id === undefined) {
            if (byCode.has(definition.code) || managed.get(definition.code))
                throw new AdminError(409, `兑换码「${definition.code}」已存在`)
            if (definition.ends_at && definition.ends_at <= now) throw new AdminError(400, '结束时间必须晚于现在')
            row = { ...definition, id: randomUUID(), enabled: true, revision: 1, created_at: now }
        } else {
            const current = managed.find(id)
            if (!current) throw new AdminError(404, '兑换码不存在')
            if (current.revision !== revision) throw new AdminError(409, '兑换码已被修改，请返回列表重新打开')
            if (definition && definition.code !== current.code) throw new AdminError(400, '兑换码保存后不能改名')
            row = { ...current, ...(definition ?? { enabled }), revision: revision + 1 }
        }
        const body = {
            requestId,
            playerId: 0,
            mode: 'server',
            persisted: true,
            sync: 'done',
            message: `兑换码「${row.code}」${
                { 'gift-code-add': '已新增', 'gift-code-edit': '已修改', 'gift-code-enable': '已启用' }[command] ??
                '已停用，玩家兑换时会提示已失效'
            }`,
        }
        managed.save(row, () =>
            this.insert.run(
                requestId,
                fingerprint,
                0,
                'server',
                command,
                JSON.stringify([row.code, ...(definition ? [JSON.stringify(definition)] : [])]),
                Date.now(),
                200,
                JSON.stringify(body),
            ),
        )
        return body
    }
    openings(kind) {
        if (!Object.hasOwn(openingKinds, kind)) throw new AdminError(400, '类别无效')
        const editor = (this.activityEditor ??= new AdminActivities(this)),
            stored = new Set(editor.rows().map((row) => row.id))
        return { items: openingList(this.game, kind, this.game.clock(), (id) => stored.has(id)) }
    }
    // `opening` null returns to the default times.
    saveOpening({ requestId, kind, id, revision, opening: input }) {
        if (
            typeof requestId !== 'string' ||
            !/^[a-zA-Z0-9-]{16,80}$/.test(requestId) ||
            typeof kind !== 'string' ||
            !Object.hasOwn(openingKinds, kind) ||
            !Number.isSafeInteger(id) ||
            !Number.isSafeInteger(revision)
        )
            throw new AdminError(400, '活动、卡池或请求 ID 无效')
        const current = openingList(this.game, kind, this.game.clock()).find((row) => row.id === id)
        if (!current) throw new AdminError(404, `${openingKinds[kind]}不存在`)
        const opening = input === null ? null : parseOpening(input, current)
        const fingerprint = JSON.stringify(['opening', kind, id, revision, opening])
        const previous = this.find.get(requestId)
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new AdminError(409, '请求 ID 已用于其他操作')
            return { ...JSON.parse(previous.result), repeated: true }
        }
        if (!this.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
        if (current.revision !== revision) throw new AdminError(409, '开放设置已被修改，请重新读取')
        if (!opening && !current.custom) throw new AdminError(409, '当前已经是默认设置')
        const body = {
            requestId,
            playerId: 0,
            mode: 'server',
            persisted: true,
            sync: 'done',
            message: `${openingKinds[kind]}「${current.name}」（ID ${id}）${opening ? '的开放设置已保存' : '已恢复默认设置'}，在线玩家会自动刷新`,
        }
        this.game.openings.save(kind, id, opening && { ...opening, revision: revision + 1 }, () =>
            this.insert.run(
                requestId,
                fingerprint,
                0,
                'server',
                opening ? 'opening-set' : 'opening-reset',
                JSON.stringify([kind, String(id), ...(opening ? [JSON.stringify(opening)] : [])]),
                Date.now(),
                200,
                JSON.stringify(body),
            ),
        )
        this.openingsChanged?.()
        return body
    }
    setBan({ playerId, requestId, ban: input }) {
        if (
            !Number.isSafeInteger(playerId) ||
            playerId < 1 ||
            typeof requestId !== 'string' ||
            !/^[a-zA-Z0-9-]{16,80}$/.test(requestId) ||
            typeof input?.banned !== 'boolean'
        )
            throw new AdminError(400, '玩家、封禁状态或请求 ID 无效')
        // The end is given either as a length counted from now or as an exact time.
        const { banned, hours, until, reason } = input
        if (banned) {
            if ((hours === undefined) === (until === undefined))
                throw new AdminError(400, '封禁时长和到期时间须填写其中一个')
            if (hours !== undefined && (!Number.isSafeInteger(hours) || hours < 1 || hours > MAX_BAN_HOURS))
                throw new AdminError(400, `封禁时长须为 1 至 ${MAX_BAN_HOURS} 小时的整数`)
            if (until !== undefined && (!Number.isSafeInteger(until) || until > MAX_DATE))
                throw new AdminError(400, '到期时间无效')
            if (typeof reason !== 'string' || !reason.trim() || reason.length > 100 || /\p{Cc}/u.test(reason))
                throw new AdminError(400, '封禁理由须为 1 至 100 个字符，且不能换行')
        }
        const args = banned ? [hours ? `${hours}h` : String(until), reason.trim()] : [],
            command = banned ? 'ban' : 'unban',
            fingerprint = JSON.stringify([command, playerId, ...args])
        const previous = this.find.get(requestId)
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new AdminError(409, '请求 ID 已用于其他操作')
            return { ...JSON.parse(previous.result), repeated: true }
        }
        if (!this.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
        const player = this.player(playerId),
            now = this.game.clock()
        if (!banned && !player.ban) throw new AdminError(409, '该玩家当前没有被封禁')
        if (until <= now) throw new AdminError(400, '到期时间必须晚于现在')
        const ban = banned ? { until: until ?? now + hours * 3600, reason: args[1], createdAt: now } : null
        const body = {
            requestId,
            playerId,
            mode: player.online ? 'online' : 'offline',
            persisted: true,
            sync: 'done',
            message: banned
                ? `已封禁账号，到期时间：${new Date(ban.until * 1000).toLocaleString('zh-CN')}，理由：${ban.reason}${player.online ? '；玩家在线，已踢下线' : ''}`
                : '已解除封禁，玩家可以重新登录',
        }
        this.game.bans.change(playerId, ban, () =>
            this.insert.run(
                requestId,
                fingerprint,
                playerId,
                body.mode,
                command,
                JSON.stringify(args),
                Date.now(),
                200,
                JSON.stringify(body),
            ),
        )
        // The ban is already in force. A connection that cannot take the notice is closed anyway.
        if (ban)
            try {
                this.expel(playerId, banNotice(this.game, playerId, ban))
            } catch (error) {
                this.logger.warn('Ban notice omitted: ' + error.message)
            }
        return body
    }
    // Maintenance ends after `minutes`, at `until`, or with neither only by hand.
    setMaintenance({ requestId, maintenance: input }) {
        if (
            typeof requestId !== 'string' ||
            !/^[a-zA-Z0-9-]{16,80}$/.test(requestId) ||
            typeof input?.enabled !== 'boolean'
        )
            throw new AdminError(400, '维护状态或请求 ID 无效')
        const { enabled, minutes, until } = input
        if (minutes !== undefined && until !== undefined) throw new AdminError(400, '维护时长和结束时间只能填写一个')
        if (
            minutes !== undefined &&
            (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > MAX_MAINTENANCE_MINUTES)
        )
            throw new AdminError(400, `维护时长须为 1 至 ${MAX_MAINTENANCE_MINUTES} 分钟的整数`)
        if (until !== undefined && (!Number.isSafeInteger(until) || until > MAX_DATE))
            throw new AdminError(400, '结束时间无效')
        const fingerprint = JSON.stringify(['maintenance', enabled, minutes ?? null, until ?? null])
        const previous = this.find.get(requestId)
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new AdminError(409, '请求 ID 已用于其他操作')
            return { ...JSON.parse(previous.result), repeated: true }
        }
        if (!this.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
        const { maintenance } = this.game,
            now = this.game.clock(),
            current = maintenance.active(now)
        if (!enabled && !current) throw new AdminError(409, '当前没有在维护')
        if (until <= now) throw new AdminError(400, '结束时间必须晚于现在')
        const row = enabled
            ? { until: until ?? (minutes ? now + minutes * 60 : 0), startedAt: current?.startedAt ?? now }
            : null
        const end = row?.until ? `自动结束时间：${new Date(row.until * 1000).toLocaleString('zh-CN')}` : '需要手动结束'
        const body = {
            requestId,
            playerId: 0,
            mode: 'server',
            persisted: true,
            sync: 'done',
            message: !enabled
                ? '维护已结束，玩家可以重新登录'
                : current
                  ? `维护结束方式已修改，${end}`
                  : `维护已开始，${this.overview().online} 位在线玩家已下线，${end}`,
        }
        maintenance.save(row, () =>
            this.insert.run(
                requestId,
                fingerprint,
                0,
                'server',
                enabled ? (current ? 'maintenance-edit' : 'maintenance-start') : 'maintenance-end',
                JSON.stringify(row ? [String(row.until)] : []),
                Date.now(),
                200,
                JSON.stringify(body),
            ),
        )
        if (enabled) this.expelAll(maintenanceNotice(this.game))
        return body
    }
    // Players who have left meanwhile are skipped.
    kickMany({ requestId, playerIds }) {
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId))
            throw new AdminError(400, '请求 ID 无效')
        const ids = this.chosenPlayers(playerIds),
            fingerprint = JSON.stringify(['kick-many', ids])
        const previous = this.find.get(requestId)
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new AdminError(409, '请求 ID 已用于其他操作')
            return { ...JSON.parse(previous.result), repeated: true }
        }
        if (!this.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
        const online = ids.filter((id) => this.online(id))
        if (!online.length) throw new AdminError(409, '所选玩家当前都不在线')
        const body = {
            requestId,
            playerId: 0,
            mode: 'many',
            persisted: true,
            sync: 'done',
            total: ids.length,
            message: `已将 ${online.length} 位玩家踢下线，他们可以重新登录${
                online.length < ids.length ? `；其余 ${ids.length - online.length} 位本来就不在线` : ''
            }`,
        }
        this.insert.run(
            requestId,
            fingerprint,
            0,
            'many',
            'kick-many',
            JSON.stringify([online.join('、')]),
            Date.now(),
            200,
            JSON.stringify(body),
        )
        for (const id of online) this.expelKicked(id)
        return body
    }
    kick({ playerId, requestId }) {
        if (
            !Number.isSafeInteger(playerId) ||
            playerId < 1 ||
            typeof requestId !== 'string' ||
            !/^[a-zA-Z0-9-]{16,80}$/.test(requestId)
        )
            throw new AdminError(400, '玩家或请求 ID 无效')
        const fingerprint = JSON.stringify(['kick', playerId])
        const previous = this.find.get(requestId)
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new AdminError(409, '请求 ID 已用于其他操作')
            return { ...JSON.parse(previous.result), repeated: true }
        }
        if (!this.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
        if (!this.player(playerId).online) throw new AdminError(409, '该玩家当前不在线')
        const body = {
            requestId,
            playerId,
            mode: 'online',
            persisted: true,
            sync: 'done',
            message: '已踢下线，玩家可以重新登录',
        }
        this.insert.run(
            requestId,
            fingerprint,
            playerId,
            body.mode,
            'kick',
            '[]',
            Date.now(),
            200,
            JSON.stringify(body),
        )
        this.expelKicked(playerId)
        return body
    }
    expelKicked(playerId) {
        // A connection that cannot take the notice is closed anyway.
        try {
            this.expel(playerId, kickNotice(this.game, playerId, KICK_REASON))
        } catch (error) {
            this.logger.warn('Kick notice omitted: ' + error.message)
        }
    }
    push(live, packets) {
        const command = this.protocol.byName.get('CSProtoGMCommand').id
        return this.deliver(
            live,
            packets.filter((packet) => packet.id !== command),
        )
    }
    // Runs one administrative write with its durable request ID and audit row.
    perform(
        { playerId, expectedOnline, requestId },
        { name, args, fingerprint: content, check, message, online, offline },
    ) {
        if (
            !Number.isSafeInteger(playerId) ||
            playerId < 1 ||
            typeof expectedOnline !== 'boolean' ||
            typeof requestId !== 'string' ||
            !/^[a-zA-Z0-9-]{16,80}$/.test(requestId)
        )
            throw new AdminError(400, '玩家、在线状态或请求 ID 无效')
        const fingerprint = JSON.stringify([playerId, expectedOnline, ...content])
        const previous = this.find.get(requestId)
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new AdminError(409, '请求 ID 已用于其他操作')
            return { status: previous.status, body: { ...JSON.parse(previous.result), repeated: true } }
        }
        let body,
            status = 200
        const mode = expectedOnline ? 'online' : 'offline'
        const save = (result, code) =>
            this.insert.run(
                requestId,
                fingerprint,
                playerId,
                mode,
                name,
                JSON.stringify(args),
                Date.now(),
                code,
                JSON.stringify(result),
            )
        try {
            if (!this.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
            this.player(playerId)
            const live = this.connection(playerId)
            if (!!live !== expectedOnline) throw new AdminError(409, '玩家在线状态已变化，请刷新预览后重新提交')
            check?.(live)
            const packets = this.store.withCommitHook(
                playerId,
                (output) => {
                    body = {
                        requestId,
                        playerId,
                        mode,
                        persisted: true,
                        sync: live ? 'pending' : 'next-login',
                        message: message(output),
                    }
                    save(body, 200)
                },
                () => (live ? online(live) : offline()),
            )
            if (live) {
                try {
                    if (!this.push(live, packets)) throw Error('connection unavailable')
                    body.sync = 'enqueued'
                } catch {
                    body.sync = 'failed'
                    body.message += '\n已保存，同步失败；请重新登录，勿重复发放。'
                }
                // Persistence already succeeded. Failure to update transport metadata must
                // never be reported as a failed grant or trigger re-execution.
                try {
                    this.update.run(JSON.stringify(body), requestId)
                } catch {
                    body.sync = 'unknown'
                }
            }
        } catch (error) {
            const committed = this.find.get(requestId)
            if (committed) {
                body = { ...JSON.parse(committed.result), sync: 'failed' }
                body.message += '\n已保存，同步失败；请重新登录，勿重复发放。'
                try {
                    this.update.run(JSON.stringify(body), requestId)
                } catch {
                    /* Committed grant stays authoritative. */
                }
                return { status: committed.status, body }
            }
            if (!error.status && !Number.isInteger(error.code))
                this.logger.warn('Administrative GM failed: ' + error.message)
            status = error.status ?? (Number.isInteger(error.code) ? 400 : 500)
            body = {
                requestId,
                playerId,
                mode,
                persisted: false,
                sync: 'none',
                message: status === 500 ? '执行失败，存档未提交，请检查服务端日志' : error.message,
                ...(Number.isInteger(error.code) ? { gameErrorCode: error.code } : {}),
            }
            save(body, status)
        }
        return { status, body }
    }
}
