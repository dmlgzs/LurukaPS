import { createHash } from 'node:crypto'
import { abyssTables } from './abyss-catalog.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { abyssRoomMillis, publishAbyssClock, startAbyssRoomClock } from './abyss-clock.js'
import { campaignReceiptMillis } from './solo-campaign-time.js'
import { publishAbyssEnemyPresence } from './abyss-presence.js'

export function abyssIntroPlan(external, run) {
    const tables = abyssTables(external),
        scene = tables.find('dungeon_scene', run.map_id),
        params = new Map()
    for (const part of String(scene?.intParam ?? '')
        .split('|')
        .filter(Boolean)) {
        const [key, value, ...extra] = part.split('#')
        ensure(
            !extra.length && !params.has(key) && Number.isSafeInteger(Number(value)),
            'Invalid abyss scene integer parameter',
            ErrorCode.GameConfig,
        )
        params.set(key, Number(value))
    }
    const stage = params.get('story_id_' + (run.wave_index + 1)) ?? 0
    if (!stage) return null
    const target = params.get('storyworldmapId_' + (run.wave_index + 1)) ?? 0
    ensure(stage > 0 && tables.find('story', stage), 'Abyss boss intro story is unavailable', ErrorCode.GameConfig)
    ensure(
        target > 0 && run.wave_objects.includes(target),
        'Abyss boss intro target is outside its wave',
        ErrorCode.GameConfig,
    )
    return { stage_id: stage, target_id: target }
}
export function beginAbyssIntro(c) {
    const run = c.state.abyssRun,
        plan = abyssIntroPlan(c.tables, run)
    if (!plan) return false
    const elapsed = abyssRoomMillis(run, campaignReceiptMillis(c))
    run.intro = {
        ...plan,
        status: 'pending',
        part_index: run.part_index,
        wave_index: run.wave_index,
        instance_id: run.instance_id,
        elapsed_before: Math.floor(elapsed / 1000),
        elapsed_before_ms: elapsed,
    }
    run.phase = 'intro'
    return true
}
export function publishAbyssIntro(c) {
    const run = c.state.abyssRun,
        intro = run?.intro
    if (run?.phase !== 'intro' || intro?.status !== 'pending' || run.map_id !== c.state.world.map_id) return false
    ensure(
        intro.instance_id === run.instance_id &&
            intro.part_index === run.part_index &&
            intro.wave_index === run.wave_index &&
            run.wave_objects?.includes(intro.target_id) &&
            c.tables.find('story', intro.stage_id),
        'Pending abyss intro does not match the current wave',
        ErrorCode.GameConfig,
    )
    const token = c.combatSessionId ?? c.connectionKey
    const connection = token && createHash('sha256').update(token).digest('hex')
    if (connection && intro.connection === connection) return false
    c.push('SCProtoAbyssBossIntro', { stage_id: intro.stage_id, target_id: intro.target_id })
    if (connection) intro.connection = connection
    return true
}
export function finishAbyssIntro(c, request) {
    const run = c.state.abyssRun,
        intro = run?.intro
    ensure(run && run.map_id === c.state.world.map_id, 'No current abyss intro', ErrorCode.AbyssNoChallengeList)
    ensure(
        intro &&
            intro.instance_id === run.instance_id &&
            intro.part_index === run.part_index &&
            intro.wave_index === run.wave_index &&
            intro.stage_id === request.stage_id,
        'Abyss intro completion does not match the issued scene story',
        ErrorCode.AbyssInvalidChallengeLevel,
    )
    if (intro.status === 'done') return {}
    ensure(
        run.phase === 'intro' && intro.status === 'pending',
        'Abyss intro is not pending',
        ErrorCode.AbyssInvalidChallengeLevel,
    )
    const elapsed = abyssRoomMillis(run, campaignReceiptMillis(c))
    intro.status = 'done'
    run.phase = 'running'
    startAbyssRoomClock(c, elapsed)
    publishAbyssClock(c)
    publishAbyssEnemyPresence(c)
    return {}
}
