import { CaptureError } from './capture-file.js'

// BagManager.rsp_syncBagInfo applies 5001 and 5008 by stack GUID. An update
// carries the resulting count, not an amount to add. Renumber only after merging.
export function capturedBag(login) {
    const stacks = new Map()
    for (const { name, data } of login) {
        const initial = name === 'CSProtoEnterGame'
        if (!initial && name !== 'CSProtoSyncPlayerData') continue
        for (const row of (initial ? data.data : data)?.sbag_infos?.items ?? []) {
            // Keep unnumbered standalone entries from older full snapshots distinct.
            const key = row.guid && row.guid !== '0' ? row.guid : null
            if (!key && !initial) throw new CaptureError('登录期间的背包变更缺少物品实例编号')
            if (!row.itemnum) {
                if (key) stacks.delete(key)
                continue
            }
            const previous = key && stacks.get(key)
            const itemid = row.itemid || previous?.itemid
            if (!itemid || !Number.isSafeInteger(row.itemnum) || row.itemnum < 1)
                throw new CaptureError('登录期间的背包物品或数量无效')
            stacks.set(key ?? row, { ...row, itemid, itemtype: row.itemtype || 3 })
        }
    }
    return [...stacks.values()]
}

// The two equipment bags have independent uint32 namespaces. A removed GUID
// still reserves its number. Deletions in the same packet follow the updates.
export function restoreCapturedEquipment(tables, state, login, heroes, heroIds, skipped) {
    const souls = new Map(),
        ornaments = new Map(),
        seen = new Set(),
        stories = new Set()
    const byHero = new Map(heroes.map((hero) => [hero.guid, hero]))
    let nextSoul = 1,
        nextOrnament = 1,
        smelt = 0,
        unknown = 0
    function after(guid) {
        if (!Number.isSafeInteger(guid) || guid < 1 || guid > 0xffffffff)
            throw new CaptureError('登录期间的装备实例编号无效')
        return guid + 1
    }
    for (const { name, data } of login) {
        if (name === 'CSProtoEnterGame' || name === 'CSProtoSyncPlayerData') {
            const bag = (name === 'CSProtoEnterGame' ? data.data : data)?.soulessence_infos
            for (const row of bag?.soulessences ?? []) {
                nextSoul = Math.max(nextSoul, after(row.guid))
                if (!tables.find('soulessence', row.id)) {
                    unknown++
                    continue
                }
                seen.add(row.id)
                souls.set(row.guid, { ...row, wear_hero: '0' })
            }
            for (const guid of bag?.del_pos ?? []) {
                nextSoul = Math.max(nextSoul, after(guid))
                souls.delete(guid)
            }
            for (const id of bag?.cfg_story_id ?? []) stories.add(id)
            if (name === 'CSProtoSyncPlayerData')
                for (const row of data.heros_info?.heros ?? []) {
                    const hero = byHero.get(heroIds.get(row.guid))
                    if (!hero || row.trail || row.type === 2) continue
                    if (row.wguid !== undefined) hero.wguid = row.wguid
                    if (row.oguid !== undefined) hero.oguid = row.oguid
                }
        } else if (name === 'CSProtoAllEquipOrnamentSync' || name === 'CSProtoUpdateOrnament') {
            for (const row of data.ornaments ?? []) {
                nextOrnament = Math.max(nextOrnament, after(row.guid))
                if (row.del) ornaments.delete(row.guid)
                else if (tables.find('accessory', row.id)) ornaments.set(row.guid, { ...row, wear_hero: '0' })
                else unknown++
            }
            for (const guid of data.guid ?? []) {
                nextOrnament = Math.max(nextOrnament, after(guid))
                ornaments.delete(guid)
            }
            smelt = data.smelt_num ?? smelt
        }
    }
    if (unknown) skipped.push(`${unknown} 条灵子或饰品记录（当前数据表里没有）`)
    for (const hero of heroes) {
        const soul = souls.get(hero.wguid)
        if (soul && soul.wear_hero === '0') soul.wear_hero = hero.guid
        else hero.wguid = 0
        hero.oguid = (hero.oguid ?? []).map((guid) => {
            const row = ornaments.get(guid)
            if (!row || row.wear_hero !== '0') return 0
            row.wear_hero = hero.guid
            return guid
        })
    }
    state.player.soulessence_infos = { soulessences: [...souls.values()] }
    if (stories.size) state.soulEssenceStoryRecords = [...stories]
    state.nextEssenceGuid = nextSoul
    state.soulessenceAcquisition = { version: 1, complete: false, seen: [...seen] }
    state.ornaments = [...ornaments.values()]
    state.nextOrnamentGuid = nextOrnament
    state.ornamentSmeltNum = smelt
    return Object.fromEntries(souls)
}
