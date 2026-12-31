import { npcArenaDeadlineSeconds } from './npc-kibo-campaign-clock.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { arenaContext, arenaEffectiveEndSeconds, secondsToArenaMs } from './npc-kibo-time.js'
import { arenaElementPacket } from './npc-kibo-controls.js'

const schedules = new WeakMap()

export function arenaStageBuffSchedule(tables, duelId) {
    let cache = schedules.get(tables)
    if (!cache) schedules.set(tables, (cache = new Map()))
    if (!cache.has(duelId)) {
        const duel = tables.find('kibo_duel', duelId)
        const schedule = String(duel.buffTime ?? '')
            .split('|')
            .filter(Boolean)
            .map((pair) => {
                const [at, id, ...extra] = pair.split('#').map(Number)
                ensure(
                    !extra.length && at > 0 && at < duel.time && Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff,
                    'Arena stage buff configuration unavailable',
                    ErrorCode.GameConfig,
                )
                return { at, id }
            })
            .sort((a, b) => a.at - b.at)
        ensure(
            new Set(schedule.map((row) => row.id)).size === schedule.length,
            'Duplicate arena stage effect',
            ErrorCode.GameConfig,
        )
        cache.set(duelId, schedule)
    }
    return cache.get(duelId)
}

const elapsed = (c) => {
    const run = c.state.combat?.npcDuel
    return run?.regular_started_at === undefined
        ? 0
        : Math.max(
              0,
              secondsToArenaMs(run.pause?.server_at ?? Math.min(c.now, arenaEffectiveEndSeconds(c))) -
                  secondsToArenaMs(run.action_started_at ?? run.regular_started_at),
          )
}

export function arenaFeverInfo(c) {
    c = arenaContext(c)
    const run = c.state.combat?.npcDuel
    // A login replays a pending stinger through the loading stage first.
    // The actual settlement snapshot follows entity readiness.
    if (run?.result)
        return c.state.multiCampaign?.arena_status === 6
            ? { status_elapsed_time: '0' }
            : (run.result_stage ?? { status_elapsed_time: '0' })
    const time = elapsed(c)
    const active = run && run.map_id === c.state.world.map_id && c.state.multiCampaign?.arena_status === 4
    return {
        ...(active && run.cost_stage_sent && { cost_change: true }),
        in_speed_stage:
            !!active && arenaStageBuffSchedule(c.tables, run.duel_id).some((row) => time >= secondsToArenaMs(row.at)),
        status_elapsed_time: String(time),
    }
}

export function publishArenaStageBuffs(c) {
    c = arenaContext(c)
    const run = c.state.combat?.npcDuel
    if (
        !run ||
        run.result ||
        run.map_id !== c.state.world.map_id ||
        c.state.multiCampaign?.arena_status !== 4 ||
        !run.entities_sent ||
        c.state.kiboDuelLoadingCompleteAt === undefined
    )
        return
    const schedule = arenaStageBuffSchedule(c.tables, run.duel_id)
    let next = run.stage_buffs_sent ? (run.stage_buff_next ?? 0) : 0
    if (next >= schedule.length) return
    const time = elapsed(c)
    if (time < secondsToArenaMs(schedule[next].at)) return
    const sent = { ...run.stage_buffs_sent }
    const actors = Object.values(run.actors)
    // Current BuffService allocates the effect ID locally. The first
    // 10705 echo, not the instruction, owns its lifetime identity.
    for (; next < schedule.length && time >= secondsToArenaMs(schedule[next].at); next++) {
        const segment = schedule[next]
        for (const actor of actors) {
            const id = actor.uuid,
                marker = `${next}:${actor.slot}`
            if (sent[marker] || !(c.state.combat.entities[id]?.hp > 0)) continue
            c.pushBefore('CSProtoElementSync', {
                add_elements: [
                    {
                        element_guid: '0',
                        element_conf_id: segment.id,
                        attacker_id: id,
                        executor_id: id,
                        source_id: id,
                        creator_id: id,
                        skill_id: 0,
                        number_layers: 1,
                        verify_source_id: 0,
                        verify_source_type: 13,
                    },
                ],
                del_elements: [],
                force_flush_agent: '0',
                reason: 0,
            })
            sent[marker] = segment.id
        }
    }
    if (!run.fever_sent)
        c.pushBefore('SCProtoKiboDuelArenaInfoSync', {
            status: 4,
            status_endtime: npcArenaDeadlineSeconds(c, run.end_at),
            enter_type: 0,
            ...arenaFeverInfo(c),
        })
    c.state.combat.npcDuel = { ...run, stage_buff_next: next, stage_buffs_sent: sent, fever_sent: true }
}

export function recordArenaStageRoot(c, element) {
    const run = c.state.combat.npcDuel
    if (
        !run?.stage_buffs_sent ||
        run.result ||
        element.verify_info?.source_type !== 13 ||
        (element.parentUniqueId && element.parentUniqueId !== '0')
    )
        return
    const { tar_id, uniqueId, buff } = element,
        actor = run.actors[tar_id]
    if (
        !actor ||
        buff.executor_id !== tar_id ||
        buff.creator_id !== tar_id ||
        buff.attacker_id !== tar_id ||
        buff.source_id !== tar_id
    )
        return
    const index = arenaStageBuffSchedule(c.tables, run.duel_id).findIndex((row) => row.id === buff.cfg_id)
    const key = `${index}:${actor.slot}`
    if (index < 0 || run.stage_buffs_sent[key] !== buff.cfg_id || run.stage_buffs?.[key]) return
    c.state.combat.npcDuel = { ...run, stage_buffs: { ...run.stage_buffs, [key]: { uniqueId, tar_id } } }
}

export function clearArenaStageBuffs(c) {
    const run = c.state.combat?.npcDuel
    if (!run?.stage_buffs && !run?.stage_buffs_sent) return
    const roots = Object.values(run.stage_buffs ?? {})
    // Old in-flight saves used server-allocated op10 roots. Only those need
    // an explicit remote delete. Native roots retire with the arena actors.
    const rows = roots
        .filter((row) => row.op === 10)
        .map((row) => ({
            op: 2,
            uniqueId: row.uniqueId,
            tar_id: row.tar_id,
            buff: { executor_id: row.tar_id, attacker_id: row.tar_id },
        }))
    if (rows.length) c.pushBefore('SCProtoBattleInfoReduceNtf', arenaElementPacket(rows))
    // The native parent reset releases injected child elements. Drop echoed
    // parent/descendant receipts too; never overwrite unrelated elements.
    const removed = new Set(roots.map((row) => row.uniqueId)),
        existing = c.state.combat.elements ?? {}
    let changed
    do {
        changed = false
        for (const [id, row] of Object.entries(existing))
            if (!removed.has(id) && removed.has(row.parentUniqueId)) {
                removed.add(id)
                changed = true
            }
    } while (changed)
    c.state.combat.elements = Object.fromEntries(Object.entries(existing).filter(([id]) => !removed.has(id)))
    c.state.combat.npcDuel = { ...run, stage_buffs: {}, stage_buffs_sent: {}, stage_buff_next: 0, fever_sent: false }
}
