import protobuf from 'protobufjs'

// A capture is the JSONL file the client-side recorder writes: one message per
// line, already decoded, with camelCase names and plural lists. The network
// traffic itself is encrypted per connection and cannot be read afterwards.
export const CAPTURE_LIMIT = 64 * 1024 * 1024
const RELOGIN = '先开始抓包，再登录游戏，进入大世界后等十几秒再停止'
const REOPEN = '保持抓包，打开游戏里的邮箱，把列表拉到底'

export class CaptureError extends Error {}

// PetStore.CollectPetInfoSync publishes a split roster only at full_end.
// Keep positions in receive order. A late fragment can complete the login,
// but later live-session changes cannot replace that login's snapshot.
function loginPetFrames(login, later, missing) {
    const frames = []
    let pending
    function append(data) {
        if (data.full_begin) pending = []
        if (!pending) {
            frames.push(data)
            return
        }
        pending.push(data)
        if (!data.full_end) return
        if (pending.length === 1) frames.push(data)
        else {
            const merged = {}
            for (const part of pending) Object.assign(merged, part)
            const bag = {}
            for (const key of ['pets', 'guid', 'add_guid', 'fight_info', 'mutation_info']) {
                bag[key] = pending.flatMap((part) => part.pet_infos?.[key] ?? [])
            }
            merged.pet_infos = bag
            merged.record_pets = pending.flatMap((part) => part.record_pets ?? [])
            frames.push(merged)
        }
        pending = undefined
    }
    for (const { name, data } of login) {
        if (name === 'CSProtoPetInfoSync') append(data)
        if (name === 'CSProtoPetBoxPositionSync') frames.push(data)
    }
    if (pending) {
        for (const { name, data } of later) {
            if (name !== 'CSProtoPetInfoSync') continue
            if (data.full_begin) break
            append(data)
            if (!pending) break
        }
        if (pending) missing.push({ data: '奇波列表的结束分包', action: RELOGIN })
    }
    return frames
}

// Identities exceed 2^53, so long integers outside of texts become strings.
function parseLine(line) {
    return JSON.parse(
        line.replace(/"(?:[^"\\]|\\.)*"|-?\d{16,}(?![\d.eE])/g, (part) => (part[0] === '"' ? part : `"${part}"`)),
    )
}
const plain = (name) => name.replaceAll('_', '').toLowerCase()
const names = new WeakMap()
function fieldFor(type, name) {
    let index = names.get(type)
    if (!index) names.set(type, (index = new Map(type.fieldsArray.map((field) => [plain(field.name), field]))))
    const key = plain(name)
    return (
        index.get(key) ??
        index.get(key.replace(/s$/, '')) ??
        index.get(key.replace(/es$/, '')) ??
        index.get(key.replace(/ies$/, 'y'))
    )
}
function convert(type, value) {
    const result = {}
    for (const [name, item] of Object.entries(value)) {
        // Bookkeeping of the client's object pool.
        if (item === null || name === 'isRecycled' || name === 'refCount') continue
        const field = fieldFor(type, name)
        if (!field) continue
        const one = (entry) =>
            field.resolvedType instanceof protobuf.Type
                ? convert(field.resolvedType, entry)
                : /64$/.test(field.type)
                  ? String(entry)
                  : entry
        result[field.name] = field.map ? item : field.repeated ? item.filter((row) => row !== null).map(one) : one(item)
    }
    return result
}

function records(text, playerSyncId) {
    const rows = []
    for (const line of text.split('\n')) {
        if (!line.trim()) continue
        let row
        try {
            row = parseLine(line.replace(/^\ufeff/, ''))
        } catch {
            // The recorder may have been stopped in the middle of the last line.
            continue
        }
        const { direction, msg } = row ?? {}
        if (!msg || !Number.isSafeInteger(msg.msgId) || (direction !== 'send' && direction !== 'receive')) continue
        rows.push({
            send: direction === 'send',
            id: msg.msgId,
            error: msg.errorId ?? 0,
            push: Number(msg.pushSeq ?? 0),
            body: msg.protoData,
            wire: msg.msgId === playerSyncId ? msg.bytes : undefined,
        })
    }
    return rows
}

function mailboxVersion(value) {
    if (value === undefined) return
    if (!/^(0|[1-9]\d{0,19})$/.test(value) || BigInt(value) > 0xffffffffffffffffn)
        throw new CaptureError('抓包里的邮箱版本不正确')
    return BigInt(value)
}

// The initial 5900 summary is the import boundary. 5902 can contain much
// older versions, and pages or pushes recorded afterwards can be newer.
function capturedMailbox(rows, summary) {
    const target = mailboxVersion(summary?.mailbox_version)
    const mails = new Map(),
        pages = new Map(),
        deltas = new Map()
    for (const { name, data } of rows) {
        if (name === 'CSProtoListMails') {
            if (data.code) continue
            const v = mailboxVersion(data.mailbox_version ?? data.summary?.mailbox_version)
            if (target === undefined) {
                // Legacy recorders without a version only establish first sight.
                for (const mail of data.mails ?? []) if (!mails.has(mail.mail_id)) mails.set(mail.mail_id, mail)
            } else if (v !== undefined && v <= target) {
                if (!pages.has(v)) pages.set(v, [])
                pages.get(v).push(data.mails ?? [])
            }
            continue
        }
        const updates = name === 'CSProtoSyncMailbox' ? data.deltas : data.delta?.changes && [data.delta]
        for (const delta of updates ?? []) {
            if (target === undefined) {
                for (const { mail } of delta.changes ?? [])
                    if (mail && !mails.has(mail.mail_id)) mails.set(mail.mail_id, mail)
                continue
            }
            const v = mailboxVersion(delta.mailbox_version)
            if (v === undefined || v > target || !v) continue
            if (delta.reset_required || mailboxVersion(delta.base_version ?? '0') === v - 1n) deltas.set(v, delta)
        }
    }
    if (target === undefined) return [...mails.values()]
    // MailStore.ApplyMailboxDeltaInternal requires adjacent versions. Stop
    // at a missing link or reset rather than reviving a possibly claimed item.
    let base = target
    while (deltas.has(base) && !deltas.get(base).reset_required) base--
    for (let v = base; v <= target; v++) {
        if (v !== base) {
            for (const { type, mail_id, mail } of deltas.get(v).changes ?? []) {
                if (type === 2) mails.delete(mail_id)
                else if (type === 1 && mail) mails.set(mail.mail_id, mail)
            }
        }
        for (const page of pages.get(v) ?? []) for (const mail of page) mails.set(mail.mail_id, mail)
    }
    return [...mails.values()]
}

// Returns the messages of the last complete login, by name and in order, or
// what is missing from it. `later` holds the messages after the world entry.
export function readCapture(protocol, text, puzzleCaptures = []) {
    if (!Array.isArray(puzzleCaptures) || !puzzleCaptures.every((part) => typeof part === 'string' && part.trim()))
        throw new CaptureError('补充抓包应为包含场景记录的文件列表')
    const rows = records(text, protocol.byName.get('CSProtoSyncPlayerData')?.id)
    if (!rows.length) throw new CaptureError('这不是能识别的抓包文件，请选择客户端抓包工具生成的 .jsonl 文件')
    const id = (name) => protocol.byName.get(name).id,
        enter = id('CSProtoEnterGame'),
        world = id('CSProtoEnterWorldMap'),
        missing = []
    const fresh = (row) => !row.send && row.id === enter && !row.error && row.body?.data && !row.body.reconnect
    let start = -1,
        entered = -1
    for (let i = rows.length - 1; i >= 0; i--)
        if (fresh(rows[i])) {
            entered = i
            break
        }
    for (let i = entered; i >= 0; i--)
        if (rows[i].send && rows[i].id === enter) {
            start = i
            break
        }
    if (entered < 0) return { missing: [{ data: '登录时下发的玩家数据', action: RELOGIN }] }
    if (start < 0) return { missing: [{ data: '登录开头的一部分数据', action: RELOGIN }] }
    const world0 = rows.findIndex((row, i) => i > entered && !row.send && row.id === world && !row.error)
    if (world0 < 0) return { missing: [{ data: '进入大世界前后的数据', action: RELOGIN }] }
    // The server numbers what it sends. A gap means the recorder lost messages.
    let last = 0,
        lost = 0
    for (const row of rows.slice(start, world0)) {
        if (row.send || !row.push) continue
        if (last && row.push > last + 1) lost += row.push - last - 1
        last = Math.max(last, row.push)
    }
    if (lost) missing.push({ data: `登录过程中的 ${lost} 条消息（抓包时漏录）`, action: RELOGIN })
    const read = (list, loginSegment = false) =>
        list.flatMap((row) => {
            const entry = protocol.byId.get(row.id)
            if (row.send || row.error || !entry?.rsp || !row.body) return []
            try {
                const type = protocol.type(entry.rsp)
                // The recorder expands absent scalar fields into zeroes. For 5008
                // use the saved protobuf when available, without array/default filling.
                if (loginSegment && row.wire) {
                    const bytes = Buffer.from(row.wire, 'base64')
                    if (!bytes.length || bytes.toString('base64') !== row.wire)
                        throw new Error('Invalid player sync bytes')
                    return [
                        { name: entry.name, data: type.toObject(type.decode(bytes), { longs: String, bytes: String }) },
                    ]
                }
                return [{ name: entry.name, data: convert(type, row.body) }]
            } catch {
                throw new CaptureError(`抓包里的消息 ${row.id} 格式不对，无法读取`)
            }
        })
    const login = read(rows.slice(start, world0 + 1), true),
        later = read(rows.slice(world0 + 1)),
        all = (name, from = login) => from.filter((row) => row.name === name).map((row) => row.data)
    for (const [name, data] of [
        ['CSProtoPetInfoSync', '奇波列表'],
        ['CSProtoHomeSync', '家园'],
        ['CSProtoTaskSync', '任务'],
        ['CSProtoStorySync', '剧情记录'],
        ['CSProtoAchievementSync', '成就'],
        ['CSProtoPetHandbookInfoSync', '奇波图鉴'],
        ['SCProtoJourneySync', '星之旅录'],
        ['CSProtoWorldExplorationSync', '地图探索度'],
        ['CSProtoWorldMapPointSync', '传送点'],
        ['CSProtoAllEquipOrnamentSync', '装备'],
        ['CSProtoPetEggInfoSync', '奇波蛋'],
        ['CSProtoGachaData', '抽卡保底'],
        ['CSProtoActivitySync', '活动'],
    ])
        if (!all(name).length) missing.push({ data, action: RELOGIN })
    const player = all('CSProtoEnterGame').at(-1)
    for (const [field, data] of [
        ['basic_info', '玩家资料'],
        ['heros_info', '角色'],
        ['sbag_infos', '背包'],
        ['attr_infos', '货币和体力'],
        ['soulessence_infos', '灵子'],
        ['group_mgrs', '编队'],
    ])
        if (!player?.data?.[field]) missing.push({ data, action: RELOGIN })
    // The hub replaces its position list. A later 6102 may finish a split
    // login, but normal production deltas belong to the live session.
    const homes = all('CSProtoHomeSync')
    const pending = new Set(
        homes
            .findLast((row) => row.home_hub)
            ?.home_hub.pos_infos?.flatMap((group) => (group.builds ?? []).map((b) => b.build_guid)),
    )
    const known = new Set()
    for (const row of homes) {
        for (const id of row.del_builds ?? []) known.delete(id)
        for (const build of row.home_builds ?? []) known.add(build.guid)
    }
    for (const id of known) pending.delete(id)
    let absent = pending.size
    for (const { name, data } of later) {
        if (!pending.size) break
        if (name !== 'CSProtoHomeSync') continue
        // Once removed, a replacement cannot prove the original contents.
        for (const id of data.del_builds ?? []) pending.delete(id)
        const found = data.home_builds?.filter((build) => pending.delete(build.guid))
        if (found?.length) {
            homes.push({ home_builds: found })
            absent -= found.length
        }
    }
    if (absent) missing.push({ data: `家园里的 ${absent} 座建筑`, action: RELOGIN })
    const mailboxRows = [...login, ...later]
    const summary = mailboxRows.find(
        (row) => row.name === 'CSProtoGetMailboxSummary' && !row.data.code && row.data.summary,
    )?.data.summary
    const mails = summary ? capturedMailbox(mailboxRows, summary) : []
    if (!summary) missing.push({ data: '邮箱概况', action: RELOGIN })
    else {
        const found = mails.filter((mail) => mail.reward?.rewards?.length && !mail.claimed).length,
            absent = (summary.unclaimed_reward_mail_count ?? 0) - found
        if (absent > 0) missing.push({ data: `${absent} 封附件未领取的邮件`, action: REOPEN })
        if (absent < 0 && summary.mailbox_version !== undefined)
            missing.push({ data: '与登录时邮箱概况一致的附件状态', action: REOPEN })
    }
    const petFrames = loginPetFrames(login, later, missing)
    const capture = { missing, login, later, homes, mails, summary, petFrames }
    // Only the selected login may establish grid usage. The request can
    // follow world entry and its empty response may have no decoded body.
    const grid = id('CSProtoClientQueryGridObjs')
    for (let index = entered + 1; index < rows.length; index++) {
        const row = rows[index]
        if (row.id === enter) break
        if (row.send && row.id === grid && !row.error) {
            capture.gridQuery = true
            break
        }
    }
    if (missing.length || !puzzleCaptures.length) return capture
    if (!player.time) throw new CaptureError('主抓包缺少登录时间，无法核对补充记录')
    const uid = player.data.basic_info.id,
        sync = id('CSProtoWorldMapSync')
    // Keep file boundaries. Only world snapshots can contribute receipts.
    capture.puzzleScenes = puzzleCaptures.map((part, index) => {
        const scene = read(records(part).filter((row) => row.id === sync))
        if (
            !scene.some(
                ({ data }) =>
                    data.cmd === 256 &&
                    data.creator_id === uid &&
                    data.player_id === uid &&
                    data.map_info?.players?.some((p) => p.player_id === uid),
            )
        )
            throw new CaptureError(`第 ${index + 1} 份补充抓包缺少同一账号进入自己世界的记录，请检查文件或取消选择`)
        return scene
    })
    return capture
}
