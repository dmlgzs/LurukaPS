// Only schemas with verified client keyed/optional-field merge semantics live
// here. This cache describes SENT data, never persistent game state.
import { EncodedMessage } from './protocol-encoder.js'
import { decodeWithRows, sameSignature, SentRow } from './sync-rows.js'
const json = (value) => JSON.stringify(value)
const forceRequests = new Set([
    'CSProtoEnterGame',
    'CSProtoRenterGame',
    'CSProtoCreatePlayer',
    'CSProtoEnterWorldMap',
    'CSProtoWorldPoint',
    'CSProtoEnterHome',
    'CSProtoWorldQuitHome',
    'CSProtoWorldMapReturnLast',
    'CSProtoCampaignCreate',
    'CSProtoCampaignQuit',
    'CSProtoEnterDungeonScene',
    'CSProtoMultiCampaignPlayerLoaded',
    'CSProtoStartDungeonClientOk',
    'CSProtoTrialGroupChange',
    'CSWorldObjAIHeroInfo',
    'CSProtoWorldObjEnemyInfo',
    'CSProtoTryCreateWorldObj',
    'CSProtoClientCreateWorldItem',
    'CSProtoClientCreateMonster',
    'CSProtoWorldMapPlayerRevive',
    'CSProtoReviveHero',
    'CSProtoTaskClientBefore',
    'CSProtoPlayableStart',
    'CSProtoPlayableCancel',
    'CSProtoGMCommand',
    'CSProtoAddChat',
])
const names = new Set([
    'CSProtoSyncPlayerData',
    'CSProtoPetInfoSync',
    'CSProtoPetEggInfoSync',
    'CSProtoHeroAttrInfoSync',
    'CSProtoObjBattleInfoSync',
    'CSProtoHomeSync',
    'CSProtoTaskSync',
    'CSProtoWorldMapMarkListSync',
    'CSProtoPlayableSync',
    'SCProtoBattlePassSync',
    'SCProtoBattlePassBatchTaskSync',
    'SCProtoBattlePassLevelExpPaySync',
    'CSProtoDailyActiveInfoSync',
])
const snapshots = new WeakMap(),
    prepared = new WeakMap()
export const canPlanSync = (name) => names.has(name)
export const recordSyncSnapshot = (packet, snapshot) => snapshots.set(packet, snapshot)

function withPayload(packet, payload) {
    if (!snapshots.has(packet)) return { ...packet, payload }
    const fields = Object.getOwnPropertyDescriptors(packet)
    fields.payload = { value: payload, enumerable: true, configurable: true, writable: true }
    return Object.defineProperties({}, fields)
}

// A synchronous durable transaction can prepare its private SENT delta before
// SQL, but publishes neither the cache nor packets until Store has committed.
export function prepareSyncPackets(protocol, session, packets, name, taskId) {
    const before = session.syncCache,
        shadow = { id: session.id, syncCache: before },
        result = optimizeSyncPackets(protocol, shadow, packets, name, taskId)
    for (const packet of result) void packet.payload
    if (session.syncCache !== before) {
        for (const packet of packets) void packet.payload
        return packets
    }
    prepared.set(result, { session, before, cache: shadow.syncCache, packets, name, taskId })
    return result
}
export function finishPreparedSync(protocol, session, packets, enabled) {
    const batch = prepared.get(packets)
    if (!batch || batch.session !== session) return
    prepared.delete(packets)
    if (enabled && session.syncCache === batch.before) {
        session.syncCache = batch.cache
        return packets
    }
    // Unknown invalidations rebase against the original validated snapshots.
    const result = enabled
        ? optimizeSyncPackets(protocol, session, batch.packets, batch.name, batch.taskId)
        : batch.packets
    for (const packet of result) void packet.payload
    return result
}
// The client's pet store keeps owned pets by GUID and no scene change clears it.
// The official server likewise sends no attributes of unchanged pets then.
const ownedPet = (id) => BigInt(id) >> 56n === 2n
const nonempty = (value) => Object.keys(value).some((key) => !Array.isArray(value[key]) || value[key].length > 0)
class Delta {
    constructor(cache, force, taskId, forceActive, copyBuckets = false) {
        this.cache = cache
        this.force = force
        this.taskId = taskId
        this.forceActive = forceActive
        this.copiedBuckets = copyBuckets ? new Set() : null
    }
    bucket(path) {
        let bucket = this.cache.get(path)
        if (!bucket) this.cache.set(path, (bucket = new Map()))
        else if (this.copiedBuckets && !this.copiedBuckets.has(path)) {
            bucket = new Map(bucket)
            this.cache.set(path, bucket)
        }
        this.copiedBuckets?.add(path)
        return bucket
    }
    fields(path, data, keep = []) {
        const bucket = this.bucket(path),
            out = {}
        for (const [key, value] of Object.entries(data)) {
            if (value === undefined || (Array.isArray(value) && !value.length)) continue
            const signature = json(value)
            if (this.force || keep.includes(key) || bucket.get(key) !== signature) out[key] = value
            bucket.set(key, signature)
        }
        return out
    }
    activeActor(id) {
        if (!this.forceActive) return false
        const manager = this.cache.get('player.groups.1'),
            groups = this.cache.get('player.groups.1.rows')
        const current = manager?.get('cur_group')
        const raw = current && groups?.get(String(JSON.parse(current)))
        const group = raw && JSON.parse(raw)
        return (
            group?.heros?.some((slot) => String(slot.hero_id) === String(id) || String(slot.pet_id) === String(id)) ??
            false
        )
    }
    // Everyone in a formation of any kind.
    formationActors() {
        const actors = new Set()
        for (const [path, rows] of this.cache)
            if (path.startsWith('player.groups.') && path.endsWith('.rows'))
                for (const row of rows.values())
                    for (const slot of JSON.parse(row).heros ?? [])
                        actors.add(String(slot.hero_id)).add(String(slot.pet_id))
        return actors
    }
    // The attributes a new scene needs: all but the pets the client has already.
    sceneAttributes(input = []) {
        const known = new Map(this.bucket('battle.attrs')),
            actors = this.formationActors()
        this.rows('battle.attrs', input, 'hero_guid')
        return input.filter((row) => {
            const id = String(row.hero_guid)
            return !(
                ownedPet(id) &&
                !actors.has(id) &&
                sameSignature(known.get(id), row instanceof SentRow ? row : json(row))
            )
        })
    }
    rows(path, input = [], key, removed = []) {
        const bucket = this.bucket(path),
            result = [],
            // A forced packet is sent as it was; its rows are only recorded.
            value = (row) => (row instanceof SentRow && !this.force ? row.value : row)
        for (const id of removed) bucket.delete(String(id))
        for (const row of input) {
            const id = row[key]
            if (id === undefined) {
                result.push(value(row))
                continue
            }
            const signature = row instanceof SentRow ? row : json(row)
            if (
                this.force ||
                (path === 'task.rows' && Number(id) === this.taskId) ||
                (path.startsWith('battle.') && this.activeActor(id)) ||
                !sameSignature(bucket.get(String(id)), signature)
            )
                result.push(value(row))
            bucket.set(String(id), signature)
        }
        // Eviction causes a later full row resend, never loss of state.
        while (bucket.size > 4096) bucket.delete(bucket.keys().next().value)
        return result
    }
    groups(input = []) {
        const result = []
        for (const manager of input) {
            const { groups = [], src, ...scalar } = manager,
                path = 'player.groups.' + manager.type
            const delta = this.fields(path, scalar),
                rows = this.rows(path + '.rows', groups, 'id')
            delete delta.type
            if (this.force || rows.length || nonempty(delta)) {
                // Populate enumerates groups unconditionally. Keep the active
                // group's complete slots when only manager metadata changed.
                const anchor = groups.find((g) => g.id === manager.cur_group) ?? groups[0]
                result.push({
                    ...delta,
                    type: manager.type,
                    ...(manager.cur_group !== undefined ? { cur_group: manager.cur_group } : {}),
                    ...(manager.src !== undefined ? { src: manager.src } : {}),
                    groups: rows.length ? rows : anchor ? [anchor] : [],
                })
            }
        }
        return result
    }
    player(input) {
        const { basic_info, attr_infos, heros_info, group_mgrs, ...other } = input
        const out = this.fields('player.other', other)
        if (basic_info) {
            const b = this.fields('player.basic', basic_info)
            if (nonempty(b)) {
                // lock_system is a full bitmap, not a keyed/scalar merge. Keep
                // an explicitly supplied snapshot with an otherwise real delta.
                if (Array.isArray(basic_info.lock_system)) b.lock_system = [...basic_info.lock_system]
                out.basic_info = b
            }
        }
        if (attr_infos) {
            const { attrs = [], ...extra } = attr_infos,
                rows = this.rows('player.attrs', attrs, 'attr_id'),
                value = { ...this.fields('player.attrs.extra', extra), attrs: rows }
            if (nonempty(value)) out.attr_infos = value
        }
        if (heros_info) {
            const { heros = [], battle_infos = [], ...extra } = heros_info
            const h = this.rows('player.heros', heros, 'guid'),
                b = this.rows('player.heroBattle', battle_infos, 'hero_id')
            const value = { ...this.fields('player.heros.extra', extra), heros: h, battle_infos: b }
            if (nonempty(value)) {
                // HeroManager also enumerates base heroes unconditionally.
                if (!h.length && heros.length) value.heros = [heros[0]]
                out.heros_info = value
            }
        }
        if (group_mgrs) {
            const groups = this.groups(group_mgrs)
            if (groups.length) out.group_mgrs = groups
        }
        return out
    }
    bag(name, input, field, rowsField) {
        const { [field]: bag, ...other } = input
        const eggScalars = name === 'CSProtoPetEggInfoSync'
        // Current OnSocket6518/06029c19 reads these uint32 getters on every
        // packet. An omitted field means zero, not keep the previous value.
        const metadata = eggScalars
            ? {
                  ...other,
                  free_reward_num: other.free_reward_num ?? 0,
                  default_catch_card_id: other.default_catch_card_id ?? 0,
              }
            : other
        // catalogAction.rsp_syncPetCatalog treats a repeat as an explicit
        // transition from 'new' (1) to 'owned' (3). It is not a replacement
        // list. In particular an unrelated pet deletion must not replay it.
        const records = name === 'CSProtoPetInfoSync' && metadata.record_pets
        if (records) delete metadata.record_pets
        const out = this.fields(name + '.meta', metadata)
        if (records?.length) {
            const path = name + '.catalog'
            let known = this.cache.get(path)
            for (const id of records) {
                if (known?.has(id)) continue
                known = this.bucket(path)
                known.set(id, true)
                ;(out.record_pets ??= []).push(id)
            }
        }
        if (bag) {
            const { [rowsField]: rows = [], guid = [], ...extra } = bag
            const value = {
                ...this.fields(name + '.bagMeta', extra),
                [rowsField]: this.rows(name + '.rows', rows, 'guid', guid),
                ...(guid.length ? { guid } : {}),
            }
            // Current native SyncPetBaseInfo0601c4ea and Lua rsp_syncPet
            // apply rows before removals. A real row can establish the Lua
            // box index before hiding that same GUID in this packet.
            if (name === 'CSProtoPetInfoSync') for (const id of guid) this.bucket(name + '.rows').delete(String(id))
            if (guid.length) Object.assign(out, metadata)
            if (nonempty(value)) out[field] = value
        }
        // A metadata delta can outlive every unchanged profile. Keep the
        // 6517 container for SkillService without waking an empty update.
        if (name === 'CSProtoPetInfoSync' && !out[field] && nonempty(out)) out[field] = {}
        if (eggScalars && nonempty(out)) {
            // OnSocket6518 calls SyncPetEggBaseInfo0601c51f even for metadata
            // changes; it dereferences the message before checking either list.
            out[field] ??= {}
            out.free_reward_num = metadata.free_reward_num
            out.default_catch_card_id = metadata.default_catch_card_id
        }
        return out
    }
    home(input) {
        const { home_builds = [], del_builds = [], wishlist = [], del_wishlist = [], ...other } = input
        const fields = this.fields('home.fields', other),
            builds = this.rows('home.builds', home_builds, 'guid', del_builds),
            // HomeModule_Wish.OnHomeSync merges by UID, then applies removals.
            // A repeated field alone cannot signal the last wish being removed.
            wishes = this.rows('home.wishes', wishlist, 'uid', del_wishlist)
        const wishDelta = {}
        if (wishes.length) wishDelta.wishlist = wishes
        if (del_wishlist.length) wishDelta.del_wishlist = del_wishlist
        if (!this.force && !nonempty(fields) && !del_builds.length) {
            if (!builds.length) return wishDelta
            // 6102 merges these full production rows by GUID. No other
            // module changed and the receiver already has the baseline.
            if (
                builds.every(
                    (row) =>
                        (row.build_type === 24 && row.collect_build_data) || (row.build_type === 15 && row.crop_info),
                )
            )
                return { home_builds: builds, ...wishDelta }
        }
        // Keep the full companion fields for other building kinds, deletes
        // and changes to the hub, technology, inventory or other modules.
        const out = { ...other, ...wishDelta }
        if (builds.length) out.home_builds = builds
        if (del_builds.length) out.del_builds = del_builds
        if (out.home_hub && !builds.length && home_builds.length) out.home_builds = [home_builds[0]]
        return out
    }
    task(input) {
        const { tasks = [], task_records = [], del_tasks = [], del_task_records = [], ...other } = input
        const out = this.fields('task.fields', other, [
            'trace_id',
            'trace_list',
            'new_task_ids',
            'next_main_id',
            'del_trace_list',
            'del_task_items',
        ])
        const rows = this.rows('task.rows', tasks, 'task_id', del_tasks),
            records = this.rows('task.records', task_records, 'task_id', del_task_records)
        if (rows.length) out.tasks = rows
        if (records.length) out.task_records = records
        if (del_tasks.length) out.del_tasks = del_tasks
        if (del_task_records.length) out.del_task_records = del_task_records
        return out
    }
    mark(input) {
        const {
            marks = [],
            del_mark_list = [],
            active_door_scene = [],
            del_active_door_scene_list = [],
            ...other
        } = input
        const out = this.fields('mark.fields', other),
            rows = this.rows('mark.rows', marks, 'guid', del_mark_list),
            doors = this.rows('mark.doors', active_door_scene, 'door_obj_id', del_active_door_scene_list)
        // Current MapStore.SyncMarkInfos applies door upserts, then deletions.
        // Tombstones are commands; forget removed rows even if this packet also
        // contains them, so an identical later activation is not suppressed.
        for (const id of del_active_door_scene_list) this.bucket('mark.doors').delete(String(id))
        if (rows.length) out.marks = rows
        if (del_mark_list.length) out.del_mark_list = del_mark_list
        if (doors.length) out.active_door_scene = doors
        if (del_active_door_scene_list.length) out.del_active_door_scene_list = del_active_door_scene_list
        return out
    }
    playable(input) {
        const { plays = [], finish = [], finish_plays = [], del_finish_plays = [], ...other } = input
        const out = this.fields('playable.fields', other)
        const finished = this.rows('playable.finish', finish, 'play_id', del_finish_plays)
        const ids = this.bucket('playable.ids'),
            added = []
        for (const id of del_finish_plays) ids.delete(String(id))
        for (const id of finish_plays) {
            if (this.force || !ids.has(String(id))) added.push(id)
            ids.set(String(id), true)
        }
        // The client empties its running playables on every sync and rebuilds
        // them from plays alone, then stops and resets the ones left out. So the
        // list is always complete, and an emptied list is worth a packet.
        const running = this.bucket('playable.running'),
            signature = json(plays),
            changed = this.force || (running.get('plays') ?? '[]') !== signature
        running.set('plays', signature)
        if (finished.length) out.finish = finished
        if (added.length) out.finish_plays = added
        if (del_finish_plays.length) out.del_finish_plays = del_finish_plays
        if (changed || nonempty(out)) {
            if (plays.length) out.plays = plays
            out.all_sync = input.all_sync ?? false
        }
        return out
    }
    // BattlePassStore.SyncBatchTaskInfo merges tasks by ID. Seed the
    // connection from 18000, never from another session's persisted state.
    battlePass(input, full) {
        const info = input.info
        if (!info?.battlepass_id) {
            if (full) {
                this.cache.delete('pass.tasks')
                this.cache.delete('pass.level')
            }
            return input
        }
        const { battlepass_id, level, exp, curr_week_exp, pay_state } = info
        const header = this.fields('pass.level', { battlepass_id, level, exp, curr_week_exp, pay_state })
        if (full || header.battlepass_id !== undefined) this.cache.delete('pass.tasks')
        const tasks = full
            ? [...(info.day_task ?? []), ...(info.week_task ?? []), ...(info.forever_task ?? [])]
            : input.one_task
        const changed = this.rows('pass.tasks', tasks, 'task_id')
        if (full) return input
        return changed.length || nonempty(header) ? { ...input, one_task: changed } : {}
    }
    dailyActive(input) {
        const group_infos = []
        for (const group of input.group_infos ?? []) {
            const { task_type, active_value, reward_ids, task_infos } = group
            const path = 'activity.' + task_type
            // This empty reset clears claimed chests in Lua, even when
            // immediate claims make the following totals match yesterday's.
            if (active_value === 0 && !task_infos?.length && !reward_ids?.length) {
                this.cache.delete(path)
                this.cache.delete(path + '.tasks')
                group_infos.push(group)
                continue
            }
            const header = this.fields(path, { value: { active_value, reward_ids } })
            const rows = this.rows(path + '.tasks', task_infos, 'task_id')
            if (rows.length || nonempty(header)) group_infos.push({ ...group, task_infos: rows })
        }
        return { group_infos }
    }
    apply(name, input) {
        if (name === 'CSProtoDailyActiveInfoSync') return this.dailyActive(input)
        if (name === 'SCProtoBattlePassSync') return this.battlePass(input, true)
        if (name === 'SCProtoBattlePassBatchTaskSync') return this.battlePass(input, false)
        if (name === 'SCProtoBattlePassLevelExpPaySync') {
            this.battlePass({ info: input }, false)
            return input
        }
        if (name === 'CSProtoSyncPlayerData') return this.player(input)
        if (name === 'CSProtoPetInfoSync') return this.bag(name, input, 'pet_infos', 'pets')
        if (name === 'CSProtoPetEggInfoSync') return this.bag(name, input, 'egg_infos', 'eggs')
        if (name === 'CSProtoHeroAttrInfoSync') return { heros: this.rows('battle.attrs', input.heros, 'hero_guid') }
        if (name === 'CSProtoObjBattleInfoSync')
            return { ...input, infos: this.rows('battle.infos', input.infos, 'uuid') }
        if (name === 'CSProtoHomeSync') return this.home(input)
        if (name === 'CSProtoTaskSync') return this.task(input)
        if (name === 'CSProtoWorldMapMarkListSync') return this.mark(input)
        if (name === 'CSProtoPlayableSync') return this.playable(input)
        return input
    }
}
// Read only the command tag; decoding a whole scene just to find its command
// needlessly materializes all world objects during an already expensive load.
function sceneCommand(protocol, packet) {
    const field = protocol.type(protocol.byId.get(packet.id).rsp).fields.cmd?.id
    const bytes = packet.payload
    let offset = 0
    const uint = () => {
        let value = 0,
            shift = 0,
            byte
        do {
            byte = bytes[offset++]
            if (shift < 32) value += (byte & 127) * 2 ** shift
            shift += 7
        } while (byte & 128)
        return value
    }
    while (offset < bytes.length) {
        const tag = uint(),
            wire = tag & 7
        if (tag >>> 3 === field && wire === 0) return uint()
        if (wire === 0) uint()
        else if (wire === 1) offset += 8
        else if (wire === 2) {
            const length = uint()
            offset += length
        } else if (wire === 5) offset += 4
        else return null
    }
    return null
}
// Prepare only the receiver's SENT bookkeeping. Do not optimize,re-encode or
// replace the actual peer packet. The caller commits synchronously after
// encoding and socket enqueue;an exception leaves the previous cache intact.
export function prepareSentPeerCache(protocol, session, packet) {
    const name = protocol.byId.get(packet.id)?.name
    if (packet.error || !packet.payload || (!names.has(name) && name !== 'CSProtoWorldMapSync')) return null
    const cache = new Map(session.syncCache ?? []),
        delta = new Delta(cache, false, undefined, false, true),
        scene = name === 'CSProtoWorldMapSync' && [256, 49].includes(sceneCommand(protocol, packet)),
        input =
            name === 'CSProtoWorldMapSync' ? null : protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        allPlay = name === 'CSProtoPlayableSync' && input.all_sync
    if (scene || allPlay)
        for (const key of cache.keys())
            if (key.startsWith('playable.') || (scene && key.startsWith('battle.'))) cache.delete(key)
    if (input) delta.apply(name, input)
    return () => {
        session.syncCache = cache
    }
}
function optimizeSyncPacketsDraft(protocol, session, packets, requestName = '', taskId) {
    // Called after the state transaction succeeded, in actual send order. Do
    // not deduplicate in packet() creation order (pushBefore can reorder it).
    const decoded = new Map()
    const read = (packet) => {
        if (!decoded.has(packet))
            decoded.set(
                packet,
                snapshots.get(packet) ??
                    decodeWithRows(protocol, protocol.byId.get(packet.id).name, packet.payload) ??
                    protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
            )
        return decoded.get(packet)
    }
    const scene = packets.some(
        (p) =>
            !p.audience &&
            (!p.recipient || p.recipient === session.id) &&
            protocol.byId.get(p.id)?.name === 'CSProtoWorldMapSync' &&
            [256, 49].includes(sceneCommand(protocol, p)),
    )
    const allPlay = packets.some(
        (p) =>
            !p.audience &&
            (!p.recipient || p.recipient === session.id) &&
            protocol.byId.get(p.id)?.name === 'CSProtoPlayableSync' &&
            read(p).all_sync,
    )
    const force = forceRequests.has(requestName) || scene || allPlay
    const login = ['CSProtoEnterGame', 'CSProtoRenterGame', 'CSProtoCreatePlayer'].includes(requestName)
    const cache = login ? new Map() : new Map(session.syncCache ?? []),
        delta = new Delta(
            cache,
            force,
            taskId,
            ['CSProtoQuickChangeGroupInfo', 'CSProtoSwitchWorldGroup', 'CSProtoWearPet'].includes(requestName),
            true,
        ),
        result = []
    // A successful house operation supplies a full lock-list snapshot. An
    // empty repeated list has no wire presence and Lua unlocks on its ACK;
    // forget the old list so locking it again cannot be mistaken for a repeat.
    if (requestName === 'CSProtoPetBoxLock' || requestName === 'CSProtoSetPetBoxSetting')
        delta.bucket('CSProtoPetInfoSync.meta').delete('lock_box_id')
    if (scene || allPlay)
        for (const key of cache.keys()) {
            if (key.startsWith('playable.') || (scene && key.startsWith('battle.') && key !== 'battle.attrs'))
                cache.delete(key)
        }
    if (scene) {
        const sent = delta.bucket('battle.attrs')
        for (const id of sent.keys()) if (!ownedPet(id)) sent.delete(id)
    }
    let restoreBattleCache = requestName === 'CSProtoMapLoadFinish'
    let formationUnlockRefresh = false
    for (const packet of packets) {
        const name = protocol.byId.get(packet.id)?.name
        if (packet.audience || (packet.recipient && packet.recipient !== session.id)) {
            result.push(packet)
            continue
        }
        if (name === 'CSProtoWorldMapSync') restoreBattleCache = true
        if (name === 'CSProtoUnLockSync' && read(packet).unlock_id?.includes(4)) formationUnlockRefresh = true
        if (['CSProtoEnterGame', 'CSProtoRenterGame', 'CSProtoCreatePlayer'].includes(name)) {
            const data = read(packet).data
            if (data) delta.player(data)
            result.push(packet)
            continue
        }
        if (!names.has(name)) {
            result.push(packet)
            continue
        }
        const input = read(packet)
        if (scene && !login && name === 'CSProtoHeroAttrInfoSync') {
            const rows = delta.sceneAttributes(input.heros),
                type = protocol.rowType(name, ['heros'])
            if (rows.length === input.heros?.length) result.push(packet)
            else if (rows.length)
                result.push(
                    withPayload(
                        packet,
                        protocol.encode(protocol.byId.get(packet.id).rsp, {
                            heros: rows.map((row) =>
                                row instanceof SentRow ? new EncodedMessage(type, row.bytes) : row,
                            ),
                        }),
                    ),
                )
            continue
        }
        // A removed pet takes its attributes with it on the client.
        if (name === 'CSProtoPetInfoSync')
            for (const id of input.pet_infos?.guid ?? []) delta.bucket('battle.attrs').delete(String(id))
        const output = delta.apply(name, input)
        // Combat events already contain only changed UUIDs; keep their event
        // semantics while updating the cache without copying the whole map.
        const refreshFormation = name === 'CSProtoSyncPlayerData' && formationUnlockRefresh && !!input.heros_info
        if (refreshFormation) formationUnlockRefresh = false
        const keep =
            force ||
            name === 'SCProtoBattlePassSync' ||
            name === 'SCProtoBattlePassLevelExpPaySync' ||
            refreshFormation ||
            // A new mount entity needs its speed even when the previous ride had the same value.
            (requestName === 'CSProtoWorldMapPlayerStatus' &&
                name === 'CSProtoHeroAttrInfoSync' &&
                input.heros?.length === 1 &&
                input.heros[0].modules?.length === 1 &&
                input.heros[0].modules[0].module_type === 6) ||
            (name === 'CSProtoObjBattleInfoSync' && (requestName === 'CSProtoBattleInfoReduce' || restoreBattleCache))
        if (keep) result.push(packet)
        else if (nonempty(output))
            result.push(withPayload(packet, protocol.encode(protocol.byId.get(packet.id).rsp, output)))
    }
    session.syncCache = cache
    return result
}

// Only the optional post-transaction optimization is recoverable here. Store
// and raw packet encoding failures occur before callers reach this function.
export function optimizeSyncPackets(protocol, session, packets, requestName = '', taskId) {
    try {
        return optimizeSyncPacketsDraft(protocol, session, packets, requestName, taskId)
    } catch (error) {
        // The original full packets will update the receiver. An old cache
        // cannot remain authoritative: a later return to its old value would
        // otherwise be suppressed. Keep borrowed maps untouched, then rebuild.
        session.syncCache = new Map()
        const request = /^(?:CSProto[A-Za-z0-9_]{1,80}|tick)$/.test(requestName) ? requestName : 'unknown'
        const errorKind = [
            'Error',
            'TypeError',
            'RangeError',
            'SyntaxError',
            'ReferenceError',
            'EvalError',
            'URIError',
            'AggregateError',
        ].includes(error?.name)
            ? error.name
            : 'UnknownError'
        console.warn('[sync-delta] optimization failed; using original encoded packets; cache reset', {
            request,
            packetCount: packets.length,
            errorKind,
        })
        return packets
    }
}
