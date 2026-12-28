import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { AdminError } from './admin-gm.js'
import { planPlayerRename, validatePlayerSignBytes } from './player-text.js'
import { syncCurrencyMirrors, syncLinkPower } from './currency.js'
import { parsePetGuid, petGuidAllocationFloor, petProvenanceEntries } from './pet-guid.js'
import { tableExportManifest } from './table-source.js'
import { petBoxCount, lockedPetBoxes } from './pet-box-locks.js'
import { requirePetModel } from './pet-model-eligibility.js'
import { AdminAssets } from './admin-assets.js'
import { upgradeInventory } from './inventory.js'
import { AdminTasks } from './admin-tasks.js'
import { liveAttributeEditReason, liveAssetFieldReason, liveKindReason } from './admin-live-edits.js'
import { syncBattle } from './battle.js'
import { markAchievementSource } from './dirty-rows.js'
import { setStamina, staminaBalance } from './stamina.js'
import { carrySequences, copyPlayerState, keepRelations } from './player-copy.js'
import { CaptureError, readCapture } from './capture-file.js'
import { NOT_IMPORTED, captureState } from './capture-import.js'

const ONLINE_RESET_REASON = '该活动的进度要在玩家离线后才能重置'
export const ACCOUNT_BACKUP_LIMIT = 16 * 1024 * 1024
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
// One line for each reason some of a bulk choice was left out.
function skippedText(skipped) {
    return [...new Set(skipped.map(([, reason]) => reason))].map((reason) => {
        const names = skipped.filter((row) => row[1] === reason).map(([name]) => name)
        return `${reason}（${names.length} 个）：${names.slice(0, 10).join('、')}${names.length > 10 ? ' 等' : ''}`
    })
}
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const check = (condition, message, status = 400) => {
    if (!condition) throw new AdminError(status, message)
}
const integer = (value, max = 0x7fffffff) => Number.isSafeInteger(value) && value >= 0 && value <= max
const labels = {
    name: '昵称',
    sign: '签名',
    level: '等级',
    experience: '经验',
    gold: '尤尼',
    diamond: '秘虹晶',
    stamina: '体力',
}

// Imported JSON never becomes executable configuration or a prototype-bearing patch.
function validateTree(root) {
    const stack = [[root, 0]]
    let nodes = 0
    while (stack.length) {
        const [value, depth] = stack.pop()
        check(++nodes <= 500000 && depth <= 80, '备份结构过大或嵌套过深')
        if (typeof value === 'number')
            check(Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)), '备份含无效数值')
        if (value && typeof value === 'object')
            for (const [key, child] of Object.entries(value)) {
                check(!['__proto__', 'prototype', 'constructor'].includes(key), '备份含不支持的对象字段')
                stack.push([child, depth + 1])
            }
    }
}

export class AdminAccounts {
    constructor(gm) {
        this.gm = gm
        this.previews = new Map()
        this.assets = new AdminAssets(gm)
        this.tasks = new AdminTasks(gm)
        this.source = {
            clientVersion: gm.protocol.clientVersion,
            tables: hash(tableExportManifest(gm.game.tables) ?? {}),
        }
    }
    snapshot(id) {
        check(Number.isSafeInteger(id) && id > 0 && this.gm.store.hasPlayer(id), '玩家不存在', 404)
        return this.gm.store.load(id).state
    }
    binding(id) {
        const account = this.gm.store.db.prepare('SELECT open_id FROM accounts WHERE id=?').get(id)
        return hash([id, account.open_id])
    }
    values(state) {
        const b = state.player.basic_info,
            stamina = this.stamina(state)
        return {
            name: Buffer.from(b.name ?? '', 'base64').toString('utf8'),
            sign: Buffer.from(b.sign ?? '', 'base64').toString('utf8'),
            level: b.lv,
            experience: b.exp ?? 0,
            gold: b.gold ?? 0,
            diamond: b.diamond ?? 0,
            ...(stamina ? { stamina: stamina.amount } : {}),
        }
    }
    // The first login creates the balance; until then there is nothing to edit.
    stamina(state) {
        if (!state.player.attr_infos?.attrs?.some((row) => row.attr_id === 3)) return null
        return staminaBalance(this.gm.game.tables, state, this.gm.game.clock())
    }
    editVersion(state, kind, operation) {
        if (kind === 'edit') {
            // Stamina recovers by itself; editTarget still checks it when it is edited.
            const { stamina, ...values } = this.values(state)
            return hash(values)
        }
        if (kind === 'task')
            return hash({
                tasks: state.tasks,
                epochs: state.taskEpochs,
                records: state.taskRecords,
                overrides: state.taskGoalOverrides,
                guards: state.taskLiveEditGuards,
            })
        if (Object.hasOwn(this.assets.editors, operation.kind))
            return hash(
                this.assets
                    .rows(state, operation.kind)
                    .map(({ id }) => [id, this.assets.snapshot(state, operation.kind, String(id))]),
            )
        // A full bag holds thousands of souls or items, so read their editable fields directly.
        if (operation.kind === 'ornaments')
            return hash(
                this.assets
                    .rows(state, 'ornaments')
                    .map((row) => [row.guid, row.id, row.lv ?? 0, row.quality ?? 0, row.grade ?? 0, !!row.lock]),
            )
        if (operation.kind === 'souls')
            return hash(
                this.assets.rows(state, 'souls').map((row) => [row.guid, row.id, row.lv, row.advance || 1, !!row.lock]),
            )
        return hash(
            this.assets.rows(state, operation.kind).map((row, index) => {
                const key = this.assets.key(row, index, state, operation.kind)
                const { values } = this.assets.editable(state, operation.kind, row)
                return [key, row.itemid ?? row.config_id ?? row.conf_id, values]
            }),
        )
    }
    editTarget(state, kind, changes) {
        if (kind === 'asset' && changes.action === 'full')
            return hash(changes.keys.map((key) => this.assets.snapshot(state, changes.kind, key)))
        if (kind === 'asset') return hash(this.assets.snapshot(state, changes.kind, changes.key))
        if (kind === 'task') return hash(this.tasks.liveTarget(state, changes.taskId))
        const keys = new Set(Object.keys(changes))
        if (keys.has('level') || keys.has('experience')) {
            keys.add('level')
            keys.add('experience')
        }
        const values = this.values(state)
        return hash([...keys].sort().map((key) => [key, values[key]]))
    }
    allowLiveEdit(id, kind, operation, state, changes) {
        check(this.gm.gmEnabled, '服务端 GM 已关闭', 403)
        const live = this.gm.connection(id)
        if (!live) return null
        const reset =
            kind === 'asset' && Object.hasOwn(this.assets.editors, operation?.kind) && operation.action === 'delete'
        check(
            kind === 'edit' ||
                kind === 'task' ||
                reset ||
                (kind === 'asset' && ['update', 'full'].includes(operation?.action)),
            '删除资产和存档恢复仍要求玩家离线',
            409,
        )
        if (reset) {
            const { row } = this.assets.find(state, operation.kind, operation.key),
                reason =
                    operation.kind === 'activities' && !this.assets.activities.resettableOnline(row)
                        ? ONLINE_RESET_REASON
                        : liveKindReason(this.gm, state, operation.kind)
            check(!reason, reason, 409)
        }
        if (kind === 'task') this.tasks.checkLive(state, operation)
        else if (kind === 'edit') {
            if (Object.keys(changes ?? {}).some((key) => ['level', 'experience'].includes(key))) {
                const reason = liveAttributeEditReason(this.gm, state)
                check(!reason, reason, 409)
            }
        } else if (operation.action === 'full') {
            const reason = liveAttributeEditReason(this.gm, state)
            check(!reason, reason, 409)
        } else {
            const { row } = this.assets.find(state, operation.kind, operation.key)
            for (const field of Object.keys(operation.changes ?? {})) {
                const reason = liveAssetFieldReason(this.gm, state, operation.kind, row, field)
                check(!reason, reason, 409)
            }
        }
        return live
    }
    profile(id) {
        const state = this.snapshot(id)
        return {
            playerId: id,
            version: this.gm.online(id) ? this.editVersion(state, 'edit') : hash(state),
            online: this.gm.online(id),
            values: this.values(state),
            fieldReasons: this.gm.online(id)
                ? {
                      level: liveAttributeEditReason(this.gm, state),
                      experience: liveAttributeEditReason(this.gm, state),
                  }
                : {},
            maxLevel: Math.max(...this.gm.game.tables.get('player_level').map((r) => r.id)),
            staminaCap: this.stamina(state)?.cap ?? null,
        }
    }
    assetList(id, kind, query, page, key) {
        const state = this.snapshot(id)
        const online = this.gm.online(id)
        const result =
            key === null ? this.assets.list(state, kind, query, page) : { item: this.assets.detail(state, kind, key) }
        if (online && result.item) {
            const { row } = this.assets.find(state, kind, key)
            result.item.fields = result.item.fields.map((field) => ({
                ...field,
                onlineReason: liveAssetFieldReason(this.gm, state, kind, row, field.key),
            }))
            if (result.item.onlineDelete === false) result.item.deleteReason = ONLINE_RESET_REASON
        }
        return {
            playerId: id,
            version: online ? this.editVersion(state, 'asset', { kind }) : hash(state),
            online,
            ...result,
        }
    }
    taskList(id, options, taskId) {
        const state = this.snapshot(id)
        const online = this.gm.online(id)
        return {
            playerId: id,
            version: online ? this.editVersion(state, 'task') : hash(state),
            online,
            ...(taskId === null
                ? this.tasks.list(state, options)
                : { item: online ? this.tasks.liveDetails(state, taskId) : this.tasks.detail(state, taskId) }),
        }
    }
    backup(id, state = this.snapshot(id)) {
        const saved = structuredClone(state)
        delete saved.player.basic_info.account
        const backup = {
            format: 'LurukaPS.player-backup',
            formatVersion: 1,
            playerId: id,
            accountBinding: this.binding(id),
            exportedAt: new Date().toISOString(),
            source: this.source,
            state: saved,
        }
        const result = { ...backup, checksum: hash(backup) }
        check(Buffer.byteLength(JSON.stringify(result)) <= ACCOUNT_BACKUP_LIMIT, '存档超过单文件16 MiB限制', 413)
        return result
    }
    petBackupDirectory(id) {
        const db = this.gm.store.db
        check(!db.memory && db.name, '当前数据库没有持久化存档目录', 409)
        return path.join(path.dirname(path.resolve(db.name)), 'pet-backups', String(id))
    }
    latestPetBackup(id) {
        const dir = this.petBackupDirectory(id)
        if (!fs.existsSync(dir)) return null
        const binding = this.binding(id)
        const names = fs
            .readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && /^edit-[0-9]{13}-[a-f0-9]{16}[.]json$/.test(entry.name))
            .map((entry) => entry.name)
            .sort()
            .reverse()
        for (const name of names) {
            const file = path.join(dir, name)
            if (fs.statSync(file).size > ACCOUNT_BACKUP_LIMIT) continue
            const data = fs.readFileSync(file, 'utf8')
            let backup
            try {
                backup = JSON.parse(data)
            } catch {
                continue
            }
            if (
                !object(backup) ||
                backup.playerId !== id ||
                backup.accountBinding !== binding ||
                backup.format !== 'LurukaPS.player-backup' ||
                backup.formatVersion !== 1 ||
                !object(backup.state) ||
                !Number.isFinite(Date.parse(backup.exportedAt))
            )
                continue
            const { checksum, ...content } = backup
            if (checksum === hash(content)) return backup
        }
        return null
    }
    petBackupInfo(id) {
        const version = hash(this.snapshot(id))
        const latest = this.latestPetBackup(id)
        return { version, checksum: latest?.checksum ?? null, exportedAt: latest?.exportedAt ?? null }
    }
    savePetChange(id, input, owner, restore = false) {
        this.offline(id)
        check(object(input), '请重新读取奇波', 400)
        let request
        if (restore) {
            this.snapshot(id)
            const backup = this.latestPetBackup(id)
            check(backup && backup.checksum === input.checksum, '备份已变化或不可用，请刷新后重试', 409)
            request = { version: input.version, backup }
        } else {
            check(input.operation?.kind === 'pets' && input.operation.action === 'update', '仅支持修改奇波')
            request = { version: input.version, operation: input.operation }
        }
        const preview = this.preview(id, restore ? 'restore' : 'asset', request, owner)
        const dir = this.petBackupDirectory(id)
        // Keep pre-restore safety copies out of the list of pre-edit snapshots.
        const base = (restore ? 'recovery-' : 'edit-') + Date.now() + '-' + randomBytes(8).toString('hex')
        const file = path.join(dir, base + '.json')
        let written = false
        try {
            try {
                fs.mkdirSync(dir, { recursive: true })
                const data = JSON.stringify(preview.rollbackBackup)
                const fd = fs.openSync(file, 'wx', 0o600)
                written = true
                try {
                    fs.writeFileSync(fd, data)
                    fs.fsyncSync(fd)
                } finally {
                    fs.closeSync(fd)
                }
                check(fs.readFileSync(file, 'utf8') === data, '备份校验失败')
            } catch {
                throw new AdminError(500, '自动备份失败，未修改存档。请检查存档目录权限和剩余空间。')
            }
            return this.commit(
                id,
                { requestId: randomBytes(16).toString('hex'), token: preview.token, confirmed: true },
                owner,
            )
        } catch (error) {
            if (written) fs.rmSync(file, { force: true })
            throw error
        } finally {
            this.previews.delete(preview.token)
        }
    }
    offline(id) {
        check(this.gm.gmEnabled, '服务端 GM 已关闭', 403)
        check(!this.gm.online(id), '资料、资产修改和存档恢复要求玩家离线，请退出游戏后重新预览', 409)
    }
    independent(id, state) {
        check(
            !this.gm.game.teamV2.roomFor(id) && !this.gm.game.legacyMatchTeams.roomFor(id),
            '请先退出组队，再修改或恢复存档',
            409,
        )
        check(!state.multiCampaign, '存档包含进行中的战斗／共享运行，请先回到普通世界再操作', 409)
    }
    patch(state, changes) {
        check(
            object(changes) &&
                Object.keys(changes).length > 0 &&
                Object.keys(changes).every((key) => Object.hasOwn(labels, key)),
            '没有修改或包含不支持的字段',
        )
        const b = state.player.basic_info,
            tables = this.gm.game.tables
        for (const key of ['name', 'sign'])
            if (Object.hasOwn(changes, key)) {
                check(typeof changes[key] === 'string' && changes[key].length <= 512, '文本格式无效')
                const encoded = Buffer.from(changes[key]).toString('base64')
                if (encoded === b[key]) continue
                if (key === 'name')
                    Object.assign(b, planPlayerRename(tables, state, { name: encoded }, this.gm.game.clock()))
                else b.sign = validatePlayerSignBytes(tables, encoded)
            }
        for (const key of ['level', 'experience', 'gold', 'diamond', 'stamina'])
            if (Object.hasOwn(changes, key)) {
                check(integer(changes[key]), `${labels[key]}必须是有效非负整数`)
                if (key === 'level') {
                    check(changes[key] > 0 && tables.find('player_level', changes[key]), '等级不存在')
                    b.lv = changes[key]
                    if (!Object.hasOwn(changes, 'experience')) b.exp = 0
                } else if (key === 'stamina') {
                    check(this.stamina(state), '玩家首次登录后才能修改体力', 409)
                    setStamina(tables, state, changes[key], this.gm.game.clock())
                } else b[key === 'experience' ? 'exp' : key] = changes[key]
            }
        const level = tables.find('player_level', b.lv)
        check(
            level && integer(b.exp) && (level.exp > 0 ? b.exp < level.exp : b.exp === 0),
            '经验必须小于当前等级的升级需求；满级经验为0',
        )
        syncCurrencyMirrors(state.player)
        syncLinkPower(tables, state)
    }
    validateState(state, id, schema) {
        validateTree(state)
        const tables = this.gm.game.tables,
            b = state?.player?.basic_info
        check(object(state) && state.schema === schema && object(b) && b.id === id, '存档结构或玩家UID不匹配')
        check(
            typeof b.name === 'string' &&
                typeof b.sign === 'string' &&
                [b.gold, b.diamond, b.exp, b.lv].every((n) => integer(n)),
            '玩家基础数据损坏',
        )
        check(
            tables.find('player_level', b.lv) &&
                Number.isInteger(state.world?.map_id) &&
                tables.find('world_city', state.world.map_id),
            '存档等级或地图配置不可用',
        )
        const lists = [
            state.player.heros_info?.heros,
            state.player.sbag_infos?.items,
            state.player.soulessence_infos?.soulessences,
            state.player.attr_infos?.attrs,
            state.player.group_mgrs,
            state.pets,
            state.petBoxes,
        ]
        check(lists.every(Array.isArray), '存档缺少角色、背包、编队或奇波列表')
        const unique = (rows, key) => {
            const ids = rows.map((row) => row?.[key])
            check(
                ids.every((v) => v !== undefined) && new Set(ids.map(String)).size === ids.length,
                '存档实例标识缺失或重复',
            )
        }
        const heroes = lists[0],
            items = lists[1],
            essences = lists[2],
            pets = lists[5],
            boxes = lists[6]
        for (const [rows, key] of [
            [heroes, 'guid'],
            [essences, 'guid'],
            [pets, 'guid'],
            [boxes, 'id'],
        ])
            unique(rows, key)
        check(items.every(object), '背包记录格式无效')
        const itemGuids = items.filter((row) => row.guid !== undefined)
        unique(itemGuids, 'guid')
        for (const item of itemGuids)
            check(
                typeof item.guid === 'string' &&
                    /^[1-9]\d{0,19}$/.test(item.guid) &&
                    BigInt(item.guid) <= 0xffffffffffffffffn,
                '背包实例编号无效',
            )
        if (state.inventoryVersion === 1) check(itemGuids.length === items.length, '背包实例编号缺失')
        const heroIds = new Set(heroes.map((row) => row.guid)),
            petIds = new Set(pets.map((row) => row.guid))
        const ref = (value, set) => value === undefined || String(value) === '0' || set.has(String(value))
        for (const hero of heroes) {
            check(typeof hero.guid === 'string' && /^\d{1,20}$/.test(hero.guid), '角色实例编号无效')
            const guid = BigInt(String(hero.guid))
            check(
                guid <= 0xffffffffffffffffn &&
                    tables.find('hero', hero.conf_id) &&
                    Number(guid & 0xffffffffn) === id &&
                    ref(hero.pet_id, petIds),
                '角色配置、所有者或关联奇波无效',
            )
        }
        for (const item of items)
            check(tables.find('common_item', item.itemid) && integer(item.itemnum, 0xffffffff), '物品配置或数量无效')
        check(essences.length <= 10000, '灵子背包容量无效')
        for (const row of essences)
            check(
                tables.find('soulessence', row.id) &&
                    integer(row.guid, 0xffffffff) &&
                    row.guid > 0 &&
                    ref(row.wear_hero, heroIds),
                '灵子配置、实例或装备角色无效',
            )
        const boxIds = new Set(boxes.map((row) => row.id)),
            slots = new Set()
        const boxCount = petBoxCount(tables),
            boxSize = Number(tables.get('game').find((row) => row.title === 'PET_BOX_LIMIT')?.value)
        check(
            Number.isInteger(boxSize) && boxSize > 0 && boxSize < 100 && pets.length <= boxCount * boxSize,
            '奇波盒子容量配置或数量无效',
        )
        check(
            boxes.every((row) => Number.isInteger(row.id) && row.id >= 1 && row.id <= boxCount),
            '奇波盒子编号无效',
        )
        lockedPetBoxes(tables, state)
        for (const row of pets) {
            requirePetModel(tables, row)
            const guid = parsePetGuid(row.guid)
            check(
                guid.type === 2 &&
                    guid.ownerId === id &&
                    tables.find('pet', row.config_id) &&
                    ref(row.hero_id, heroIds),
                '奇波配置、所有者或关联角色无效',
            )
            if (row.box_id) {
                check(
                    Number.isInteger(row.box_id) &&
                        boxIds.has(Math.floor(row.box_id / 100)) &&
                        row.box_id % 100 >= 1 &&
                        row.box_id % 100 <= boxSize &&
                        !slots.has(row.box_id),
                    '奇波盒子位置无效或重复',
                )
                slots.add(row.box_id)
            }
        }
        petProvenanceEntries(state)
        const floor = petGuidAllocationFloor(tables, state)
        if (state.petGuidAllocation)
            check(
                state.petGuidAllocation.version === 1 &&
                    state.petGuidAllocation.ownerId === id &&
                    integer(state.petGuidAllocation.nextIndex, 0x1000000) &&
                    state.petGuidAllocation.nextIndex >= floor,
                '奇波实例分配记录无效',
            )
        if (state.nextEssenceGuid !== undefined)
            check(
                integer(state.nextEssenceGuid, 0x100000000) &&
                    state.nextEssenceGuid >= Math.max(1, ...essences.map((row) => row.guid + 1)),
                '灵子实例分配记录无效',
            )
        for (const manager of state.player.group_mgrs) {
            check(Array.isArray(manager?.groups), '编队结构无效')
            for (const group of manager.groups) {
                check(Array.isArray(group?.heros) && ref(group.control, heroIds), '编队控制角色无效')
                for (const slot of group.heros)
                    check(
                        object(slot) && ref(slot.hero_id, heroIds) && ref(slot.pet_id, petIds),
                        '编队引用了不存在的角色或奇波',
                    )
            }
        }
        try {
            this.gm.protocol.encode(this.gm.protocol.byName.get('CSProtoEnterGame').rsp, { data: state.player })
        } catch {
            throw new AdminError(400, '存档中的玩家协议结构无效')
        }
    }
    prune(owner) {
        for (const [token, preview] of this.previews)
            if (Date.now() >= preview.expiresAt || (owner && preview.owner === owner)) this.previews.delete(token)
    }
    keepPreview(owner, saved, preview) {
        this.prune(owner)
        const bytes = Buffer.byteLength(JSON.stringify(saved))
        check(bytes <= ACCOUNT_BACKUP_LIMIT, '存档过大', 413)
        const used = [...this.previews.values()].reduce((n, row) => n + row.bytes, 0)
        check(this.previews.size < 16 && used + bytes <= 32 * 1024 * 1024, '待确认操作过多，请稍后重试', 429)
        const token = randomBytes(32).toString('base64url'),
            expiresAt = Date.now() + 5 * 60 * 1000
        this.previews.set(token, { ...preview, owner, expiresAt, bytes })
        return { token, expiresAt }
    }
    // An overwritten save never reuses instance identifiers the player already had.
    continueIdentities(replacement, current, id) {
        replacement.player.basic_info.account = current.player.basic_info.account
        if (current.nextItemGuid !== undefined || replacement.nextItemGuid !== undefined) {
            const values = [
                current.nextItemGuid ?? '1',
                replacement.nextItemGuid ?? '1',
                ...current.player.sbag_infos.items.map((row) => String(BigInt(row.guid ?? '0') + 1n)),
            ].map(BigInt)
            replacement.nextItemGuid = String(values.reduce((a, b) => (a > b ? a : b)))
        }
        if (current.nextPetSequence !== undefined || replacement.nextPetSequence !== undefined)
            replacement.nextPetSequence = Math.max(current.nextPetSequence ?? 1, replacement.nextPetSequence ?? 1)
        replacement.nextEssenceGuid = Math.max(
            current.nextEssenceGuid ?? 1,
            replacement.nextEssenceGuid ?? 1,
            ...current.player.soulessence_infos.soulessences.map((row) => row.guid + 1),
        )
        replacement.petGuidAllocation = {
            version: 1,
            ownerId: id,
            nextIndex: Math.max(
                current.petGuidAllocation?.nextIndex ?? 1,
                replacement.petGuidAllocation?.nextIndex ?? 1,
                petGuidAllocationFloor(this.gm.game.tables, current),
                petGuidAllocationFloor(this.gm.game.tables, replacement),
            ),
        }
    }
    // Callbacks still expected by the connection that played this save.
    clearRuntime(state) {
        delete state.pendingTaskStorySync
        if (state.world) {
            delete state.world.mountActionLifecycle
            delete state.world.eventRuntime
        }
        if (state.storyCampaign) delete state.storyCampaign.task_context_loaded_map
    }
    comparison(current, replacement) {
        const counts = ({ player, pets }) =>
            [player.heros_info.heros, pets, player.soulessence_infos.soulessences]
                .map((rows) => rows.length)
                .join(' / ')
        const before = this.values(current),
            after = this.values(replacement)
        return [
            ...['level', 'gold', 'diamond'].map((key) => [labels[key], `${before[key]} → ${after[key]}`]),
            ['角色 / 奇波 / 灵子', `${counts(current)} → ${counts(replacement)}`],
        ]
    }
    copyTarget(input) {
        const db = this.gm.store.db
        if (input.targetId !== undefined) {
            check(Number.isSafeInteger(input.targetId) && input.targetId > 0, '目标 UID 无效')
            check(this.gm.store.hasPlayer(input.targetId), '目标 UID 不存在，要新建账号请改填 openid', 404)
            const { open_id: openId } = db.prepare('SELECT open_id FROM accounts WHERE id=?').get(input.targetId)
            return { id: input.targetId, openId }
        }
        const { openId } = input
        check(
            typeof openId === 'string' &&
                openId.length > 0 &&
                openId === openId.trim() &&
                !/[\x00-\x1f\x7f]/.test(openId) &&
                Buffer.byteLength(openId) <= 128,
            'openid 不能为空、首尾不能有空格，且不超过 128 字节',
        )
        return { id: db.prepare('SELECT id FROM accounts WHERE open_id=?').get(openId)?.id, openId }
    }
    copyFor(source, from, id, current) {
        const state = copyPlayerState(this.gm.protocol, source, from, id)
        keepRelations(state, current)
        this.clearRuntime(state)
        return state
    }
    // A save from an older version may fail the strict rules for backups until
    // its next login repairs it. The copy is then repaired by that login as well.
    checkCopy(source, from, copy, id) {
        try {
            this.validateState(source, from, source.schema)
        } catch (error) {
            if (error instanceof AdminError) return
            throw error
        }
        this.validateState(copy, id, source.schema)
    }
    // Copies the save of player `from` onto another account. An unknown openid
    // gets a new account, which has nothing to overwrite.
    previewCopy(from, input, owner) {
        check(this.gm.gmEnabled, '服务端 GM 已关闭', 403)
        const source = this.snapshot(from),
            target = this.copyTarget(input)
        check(target.id !== from, '来源和目标是同一个玩家')
        const name = this.values(source).name || '未命名玩家',
            changes = { from, name, openId: target.openId }
        try {
            this.independent(from, source)
        } catch (error) {
            throw error instanceof AdminError ? new AdminError(error.status, '来源玩家：' + error.message) : error
        }
        delete source.player.basic_info.account
        if (target.id === undefined) {
            // Any problem shows now rather than when the account is being created.
            const id = (this.gm.store.db.prepare('SELECT max(id) AS id FROM accounts').get().id ?? 0) + 1
            this.checkCopy(source, from, this.copyFor(source, from, id), id)
            const kept = this.keepPreview(owner, source, { id: from, kind: 'copy', source, changes })
            return { ...kept, playerId: from, kind: 'copy', created: true, target, summary: [], warnings: [] }
        }
        const { id } = target
        this.offline(id)
        const current = this.snapshot(id),
            replacement = this.copyFor(source, from, id, current)
        this.independent(id, current)
        this.continueIdentities(replacement, current, id)
        this.checkCopy(source, from, replacement, id)
        const targetName = this.values(current).name || '未命名玩家'
        const kept = this.keepPreview(owner, replacement, {
            id,
            kind: 'copy',
            version: hash(current),
            binding: this.binding(id),
            replacement,
            online: false,
            changes,
            actionLabel: '复制存档',
        })
        return {
            ...kept,
            playerId: id,
            kind: 'copy',
            created: false,
            target: { ...target, name: targetName },
            summary: [
                ['复制来源', `${name} · UID ${from}`],
                ['昵称', `${targetName} → ${name}`],
                ...this.comparison(current, replacement),
                ['保留不变', '目标账号的 UID、openid、好友和聊天'],
            ],
            warnings: [`${targetName}（UID ${id}）现有的存档会被整个覆盖，包括角色、奇波、背包、家园和任务进度`],
            online: false,
            actionLabel: '复制存档',
            rollbackBackup: this.backup(id, current),
        }
    }
    // Turns the login in a capture of the official server into a new account.
    // Nothing is created while a part of it is missing, and an openid that
    // already has an account is refused.
    previewCapture(input, owner) {
        check(this.gm.gmEnabled, '服务端 GM 已关闭', 403)
        check(typeof input.capture === 'string', '请选择抓包文件')
        const target = this.copyTarget({ openId: input.openId })
        check(
            target.id === undefined,
            `openid「${target.openId}」已有账号（UID ${target.id}），不能覆盖，请换一个 openid`,
            409,
        )
        const { game, protocol, store } = this.gm
        let built
        try {
            const capture = readCapture(protocol, input.capture)
            if (capture.missing.length) return { missing: capture.missing }
            built = captureState({
                tables: game.tables,
                game,
                capture,
                openId: target.openId,
                now: Math.floor(Date.now() / 1000),
            })
        } catch (error) {
            if (error instanceof CaptureError) throw new AdminError(400, error.message)
            console.warn('[capture-import] ' + error.stack)
            throw new AdminError(400, '抓包里的玩家数据和当前版本的数据表对不上，无法导入：' + error.message)
        }
        const { state, uid, at, skipped } = built
        delete state.player.basic_info.account
        const id = (store.db.prepare('SELECT max(id) AS id FROM accounts').get().id ?? 0) + 1
        try {
            // Any problem shows now rather than at the first login.
            const trial = this.importFor(state, uid, id)
            game.loginPackets(
                trial,
                { id, token: 'capture-import' },
                { reconnect: false },
                { seq: 1, pushSeq: 0 },
                protocol.byName.get('CSProtoEnterGame').id,
            )
        } catch (error) {
            if (error instanceof AdminError) throw error
            console.warn('[capture-import] ' + error.stack)
            throw new AdminError(400, '试登录没有通过，无法导入：' + error.message)
        }
        const name = this.values(state).name || '未命名玩家',
            { player } = state
        const kept = this.keepPreview(owner, state, {
            id: 0,
            kind: 'capture',
            source: state,
            changes: { from: uid, name, openId: target.openId },
        })
        return {
            ...kept,
            missing: [],
            openId: target.openId,
            summary: [
                ['玩家', `${name}（官服 UID ${uid}）`],
                ['抓包里的登录时间', new Date(at * 1000).toLocaleString('zh-CN')],
                ['玩家等级 / 家园等级', `${player.basic_info.lv} / ${state.home?.level ?? 1}`],
                [
                    '角色 / 奇波 / 灵子 / 装备',
                    [player.heros_info.heros, state.pets, player.soulessence_infos.soulessences, state.ornaments]
                        .map((rows) => rows.length)
                        .join(' / '),
                ],
                ['道具种类', String(player.sbag_infos.items.length)],
                ['尤尼 / 秘虹晶', `${player.basic_info.gold} / ${player.basic_info.diamond}`],
                ['进行中 / 已完成的任务', `${state.tasks.length} / ${state.taskRecords.length}`],
            ],
            skipped,
            notImported: NOT_IMPORTED,
        }
    }
    importFor(source, from, id) {
        const state = copyPlayerState(this.gm.protocol, source, from, id)
        this.validateState(state, id, state.schema)
        return state
    }
    createCopy(input, preview, fingerprint) {
        const { store, insert } = this.gm,
            { from, openId, name } = preview.changes,
            imported = preview.kind === 'capture'
        let result
        store.db
            .transaction(() => {
                check(
                    !store.db.prepare('SELECT 1 FROM accounts WHERE open_id=?').get(openId),
                    imported
                        ? '这个 openid 刚刚有了账号，不能覆盖，请换一个 openid'
                        : '这个 openid 刚刚有了账号，请重新操作并确认是否覆盖',
                    409,
                )
                const { id } = store.login(openId, (id) => {
                    const state = imported
                        ? this.importFor(preview.source, from, id)
                        : this.copyFor(preview.source, from, id)
                    state.player.basic_info.account = Buffer.from(openId).toString('base64')
                    if (!imported) this.checkCopy(preview.source, from, state, id)
                    return state
                })
                if (!imported) carrySequences(store.db, from, id)
                result = {
                    requestId: input.requestId,
                    playerId: id,
                    persisted: true,
                    created: true,
                    sync: 'next-login',
                    mode: 'offline',
                    message: imported
                        ? `已导入官服玩家 ${name}，UID ${id}，用 openid「${openId}」登录即可`
                        : `已新建账号并复制 UID ${from} 的存档，用 openid「${openId}」登录即可`,
                }
                insert.run(
                    input.requestId,
                    fingerprint,
                    id,
                    'offline',
                    imported ? 'account-import' : 'account-copy',
                    JSON.stringify([JSON.stringify(preview.changes)]),
                    Date.now(),
                    200,
                    JSON.stringify(result),
                )
            })
            .immediate()
        return result
    }
    preview(id, kind, input, owner) {
        const current = this.snapshot(id),
            live = this.allowLiveEdit(id, kind, input.operation, current, input.changes),
            online = !!live,
            version = online ? this.editVersion(current, kind, input.operation) : hash(current)
        const randomDraws = []
        const rng = (max) => {
            const value = this.gm.game.rng(max)
            randomDraws.push({ max, value })
            return value
        }
        let replacement,
            summary,
            warnings = [],
            changes,
            actionLabel
        check(input.version === version, '玩家数据已变化，请重新读取资料或预览', 409)
        if (kind === 'edit') {
            changes = structuredClone(input.changes)
            replacement = structuredClone(current)
            this.patch(replacement, changes)
            const before = this.values(current),
                after = this.values(replacement)
            summary = Object.keys(changes).map((key) => [labels[key], `${before[key]} → ${after[key]}`])
        } else if (kind === 'task') {
            if (!online) this.independent(id, current)
            replacement = structuredClone(current)
            changes = structuredClone(input.operation)
            const result = online ? this.tasks.applyLive(replacement, changes) : this.tasks.apply(replacement, changes)
            summary = result.summary
            warnings = result.warnings
            actionLabel = result.label
        } else if (kind === 'asset') {
            if (!online) this.independent(id, current)
            replacement = structuredClone(current)
            changes = structuredClone(input.operation)
            if (changes?.action === 'full') {
                const plan = this.assets.planFull(current, changes, online)
                changes = plan.operation
                warnings = skippedText(plan.skipped)
            }
            const result = this.assets.apply(replacement, changes, null, online ? rng : undefined)
            this.validateState(replacement, id, current.schema)
            summary = result.summary
            actionLabel = result.label
        } else {
            const backup = input.backup
            validateTree(backup)
            check(
                object(backup) && backup.format === 'LurukaPS.player-backup' && backup.formatVersion === 1,
                '不是受支持的账号备份文件',
            )
            const { checksum, ...content } = backup
            check(typeof checksum === 'string' && checksum === hash(content), '备份校验失败，文件可能已损坏')
            check(backup.playerId === id && backup.accountBinding === this.binding(id), '备份不属于当前UID或登录账号')
            check(Number.isFinite(Date.parse(backup.exportedAt)) && object(backup.source), '备份时间或来源信息无效')
            replacement = structuredClone(backup.state)
            this.independent(id, current)
            if (replacement?.inventoryVersion !== 1 && Array.isArray(replacement?.player?.sbag_infos?.items))
                try {
                    check(replacement.player.sbag_infos.items.every(object), '旧背包记录格式无效')
                    upgradeInventory(replacement)
                } catch (error) {
                    if (error.status || Number.isInteger(error.code)) throw error
                    throw new AdminError(400, '旧背包实例记录损坏，无法迁移')
                }
            this.validateState(replacement, id, current.schema)
            this.independent(id, replacement)
            this.continueIdentities(replacement, current, id)
            this.clearRuntime(replacement)
            if (hash(backup.source) !== hash(this.source))
                warnings.push('备份来源与当前服务不同，请核对资源和玩法配置；来源标记将按备份保留。')
            summary = [
                ['备份时间', new Date(backup.exportedAt).toLocaleString('zh-CN')],
                ['昵称', this.values(replacement).name],
                ...this.comparison(current, replacement),
                ['覆盖范围', '当前UID的个人存档；共享组队、聊天与全局记录不回滚'],
            ]
        }
        const rollbackBackup = kind !== 'edit' || online ? this.backup(id, current) : undefined
        const { token, expiresAt } = this.keepPreview(owner, replacement, {
            id,
            kind,
            version,
            binding: this.binding(id),
            replacement: online ? undefined : replacement,
            online,
            session: live?.session,
            target: online ? this.editTarget(current, kind, changes) : undefined,
            randomDraws,
            changes,
            actionLabel,
        })
        return {
            token,
            playerId: id,
            kind,
            expiresAt,
            summary,
            warnings,
            online,
            ...(actionLabel ? { actionLabel } : {}),
            ...(rollbackBackup ? { rollbackBackup } : {}),
        }
    }
    commit(id, input, owner) {
        check(
            typeof input.requestId === 'string' &&
                /^[a-zA-Z0-9-]{16,80}$/.test(input.requestId) &&
                typeof input.token === 'string',
            '请求ID或预览标识无效',
        )
        const fingerprint = JSON.stringify(['account', id, input.token, input.confirmed === true])
        const previous = this.gm.find.get(input.requestId)
        if (previous) {
            check(previous.fingerprint === fingerprint, '请求ID已用于其他操作', 409)
            return { ...JSON.parse(previous.result), repeated: true }
        }
        this.prune()
        const preview = this.previews.get(input.token)
        check(preview && preview.owner === owner && preview.id === id, '预览已失效，请重新预览', 409)
        check(input.confirmed === true, '请确认目标与覆盖内容')
        if (preview.source) {
            check(this.gm.gmEnabled, '服务端 GM 已关闭', 403)
            const result = this.createCopy(input, preview, fingerprint)
            this.previews.delete(input.token)
            return result
        }
        const live = this.gm.connection(id)
        check(
            !!live === preview.online && (!live || live.session === preview.session),
            '玩家在线状态或连接已变化，请重新预览',
            409,
        )
        if (live) return this.commitOnline(id, input, preview, fingerprint, live)
        this.offline(id)
        const current = this.snapshot(id)
        check(hash(current) === preview.version, '玩家数据已变化，请刷新后重新预览', 409)
        if (preview.kind !== 'edit') {
            this.independent(id, current)
            this.independent(id, preview.replacement)
            if (preview.kind === 'task') this.tasks.validate(preview.replacement)
            else if (preview.kind !== 'copy') this.validateState(preview.replacement, id, current.schema)
        }
        const result = {
            requestId: input.requestId,
            playerId: id,
            persisted: true,
            sync: 'next-login',
            mode: 'offline',
            message:
                preview.kind === 'edit'
                    ? '玩家资料已修改'
                    : ['asset', 'task'].includes(preview.kind)
                      ? `${preview.actionLabel}已保存`
                      : preview.kind === 'copy'
                        ? `已复制 UID ${preview.changes.from} 的存档`
                        : '个人存档已恢复',
        }
        this.gm.store.withCommitHook(
            id,
            () => {
                if (preview.kind === 'copy') carrySequences(this.gm.store.db, preview.changes.from, id)
                this.gm.insert.run(
                    input.requestId,
                    fingerprint,
                    id,
                    'offline',
                    'account-' + preview.kind,
                    JSON.stringify(
                        preview.kind !== 'restore' ? [JSON.stringify(preview.changes)] : [hash(preview.replacement)],
                    ),
                    Date.now(),
                    200,
                    JSON.stringify(result),
                )
            },
            () =>
                this.gm.store.transact(id, 0, (state) => {
                    check(
                        hash(state) === preview.version && this.binding(id) === preview.binding,
                        '玩家数据或登录绑定已变化，请重新预览',
                        409,
                    )
                    this.offline(id)
                    if (preview.kind !== 'edit') this.independent(id, state)
                    if (preview.kind === 'edit') this.patch(state, preview.changes)
                    else {
                        for (const key of Object.keys(state)) delete state[key]
                        Object.assign(state, structuredClone(preview.replacement))
                    }
                }),
        )
        this.previews.delete(input.token)
        return result
    }
    commitOnline(id, input, preview, fingerprint, live) {
        const result = {
            requestId: input.requestId,
            playerId: id,
            persisted: true,
            sync: 'pending',
            mode: 'online',
            message: preview.kind === 'edit' ? '玩家资料已修改' : `${preview.actionLabel}已保存`,
        }
        let packets
        try {
            packets = this.gm.store.withCommitHook(
                id,
                () =>
                    this.gm.insert.run(
                        input.requestId,
                        fingerprint,
                        id,
                        'online',
                        'account-' + preview.kind,
                        JSON.stringify([JSON.stringify(preview.changes)]),
                        Date.now(),
                        200,
                        JSON.stringify(result),
                    ),
                () =>
                    this.gm.game.dispatchAdminEdit(live.session, (context) => {
                        check(
                            this.gm.connection(id)?.session === preview.session && this.binding(id) === preview.binding,
                            '玩家连接或登录绑定已变化，请重新预览',
                            409,
                        )
                        this.allowLiveEdit(id, preview.kind, preview.changes, context.state, preview.changes)
                        check(
                            this.editTarget(context.state, preview.kind, preview.changes) === preview.target,
                            '目标资料或实例已变化，请重新预览',
                            409,
                        )
                        if (preview.kind === 'edit') {
                            this.patch(context.state, preview.changes)
                            if (Object.hasOwn(preview.changes, 'level')) {
                                markAchievementSource(context.state, 'level')
                                syncBattle(context)
                            }
                        } else if (preview.kind === 'task') {
                            this.tasks.applyLive(context.state, preview.changes, context)
                        } else {
                            let draw = 0
                            this.assets.apply(context.state, preview.changes, context, (max) => {
                                const saved = preview.randomDraws[draw++]
                                check(saved?.max === max, '配色配置已变化，请重新预览', 409)
                                return saved.value
                            })
                            check(draw === preview.randomDraws.length, '配色配置已变化，请重新预览', 409)
                            this.validateState(context.state, id, context.state.schema)
                        }
                    }),
            )
        } catch (error) {
            if (!this.gm.find.get(input.requestId)) throw error
            result.sync = 'failed'
        }
        this.previews.delete(input.token)
        if (packets) {
            try {
                const command = this.gm.protocol.byName.get('CSProtoGMCommand').id
                check(
                    this.gm.deliver(
                        live,
                        packets.filter((packet) => packet.id !== command),
                    ),
                    '在线连接不可用',
                    409,
                )
                result.sync = 'enqueued'
            } catch {
                result.sync = 'failed'
            }
        }
        if (result.sync === 'failed') result.message += '\n已保存，同步失败；请重新登录，勿重复执行。'
        try {
            this.gm.update.run(JSON.stringify(result), input.requestId)
        } catch {
            result.sync = 'unknown'
        }
        return result
    }
}
