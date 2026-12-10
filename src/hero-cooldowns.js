import { matchesHeroSkillEvidence } from './hero-skill-evidence.js'
import { heroSkillSlotBindings, petSkillSlotBindings } from './battle.js'
import { activeFormationManager, temporaryHeroes, temporaryPets } from './trial-actors.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'
import { sceneModePayload } from './scene-mode.js'
import { boundedSet } from './combat-state.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const uint = (n) => Number.isSafeInteger(n) && n >= 0
const stamp = (v) => typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v) && BigInt(v) <= 0xffffffffffffffffn
const warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn('[hero-cooldowns]', JSON.stringify({ reason, action: 'skip-unproven-cooldown' }))
}
function ledger(c) {
    const saved = c.state.combat?.map_id === c.state.world.map_id ? c.state.combat.heroCooldowns : undefined
    if (saved === undefined) return null
    ensure(
        object(saved) &&
            saved.version === 1 &&
            object(saved.actors) &&
            Object.keys(saved.actors).length <= 64 &&
            (saved.paused_at_ms === undefined || uint(saved.paused_at_ms)),
        'Hero cooldown ledger is malformed',
        ErrorCode.GameConfig,
    )
    return saved
}
function row(value) {
    ensure(
        object(value) &&
            uint(value.skill_id) &&
            value.skill_id > 0 &&
            stamp(value.begin_time) &&
            stamp(value.cd_time_p) &&
            BigInt(value.cd_time_p) >= BigInt(value.begin_time) &&
            uint(value.cd) &&
            value.cd <= 0xffffffff,
        'Hero cooldown record is malformed',
        ErrorCode.GameConfig,
    )
    return value
}

// Keep the accepted client's deadline separately from the running animation.
// No new cooldown formula or charge regeneration rule is inferred here.
export function recordHeroCooldown(c, hero, request, proof) {
    if (!matchesHeroSkillEvidence(proof, c, hero, request)) return false
    return recordCooldown(c, hero.guid, request)
}

export function recordPetCooldown(c, pet, request) {
    if (!pet || c.state.sharedTeamRun || c.state.combat?.npcDuel) return false
    const manager = activeFormationManager(c.state),
        group = manager?.groups.find((g) => g.id === manager.cur_group)
    if (!group?.heros.some((slot) => slot.pet_id === pet.guid && slot.hero_id !== '0')) return false
    const slots = petBindings(c, pet)?.get(request.skill?.skill_id)
    if (!slots?.size || (request.skill.slot && !slots.has(request.skill.slot))) return false
    return recordCooldown(c, pet.guid, request)
}

function petBindings(c, pet) {
    try {
        return petSkillSlotBindings(c.tables, c.state, pet)
    } catch {
        diagnose('current-pet-cooldown-bindings-unavailable')
        return null
    }
}

// Preserve the version1 actor-guid ledger for old hero records. Pet facts use
// the same time/pause accounting; publishing still checks current bindings.
function recordCooldown(c, guid, request) {
    const skill = request.skill,
        logic = arenaSkillLogic(c.tables, skill.skill_id)
    if (logic?.coolDownCount !== 0) return false // Charge reconstruction remains TODO.
    const begin = String(skill.begin_time ?? '0'),
        end = String(skill.cd_time_p ?? '0')
    if (
        !stamp(begin) ||
        !stamp(end) ||
        begin === '0' ||
        BigInt(end) < BigInt(begin) ||
        BigInt(end) - BigInt(begin) > 0xffffffffn
    ) {
        diagnose('accepted-cast-has-no-supported-deadline')
        return false
    }
    const saved = ledger(c) ?? { version: 1, actors: {} },
        skills = { ...saved.actors[guid] },
        previous = skills[skill.skill_id]
    if (previous && BigInt(row(previous).begin_time) >= BigInt(begin)) return false
    boundedSet(
        skills,
        skill.skill_id,
        { skill_id: skill.skill_id, begin_time: begin, cd_time_p: end, cd: Number(BigInt(end) - BigInt(begin)) },
        128,
    )
    const actors = { ...saved.actors }
    boundedSet(actors, guid, skills, 64)
    c.state.combat.heroCooldowns = { ...saved, actors }
    return true
}
export function reconcileHeroCooldownPause(c) {
    const saved = ledger(c)
    if (!saved) return
    const selected = sceneModePayload(c.tables, c.state),
        pausable = selected && c.tables.find('scene_mode', selected.mode)?.isTimeStop === 1,
        nowMs = c.arena_now_ms ?? c.now * 1000
    ensure(uint(nowMs), 'Hero cooldown pause anchor is malformed', ErrorCode.GameConfig)
    if (pausable && c.state.world.pause?.operate) {
        if (saved.paused_at_ms === undefined) c.state.combat.heroCooldowns = { ...saved, paused_at_ms: nowMs }
        return
    }
    if (saved.paused_at_ms === undefined) return
    const delta = BigInt(Math.max(0, nowMs - saved.paused_at_ms)),
        actors = {}
    for (const [guid, skills] of Object.entries(saved.actors)) {
        ensure(
            object(skills) && Object.keys(skills).length <= 128,
            'Hero cooldown actor is malformed',
            ErrorCode.GameConfig,
        )
        actors[guid] = Object.fromEntries(
            Object.entries(skills).map(([id, value]) => {
                const current = row(value),
                    end = BigInt(current.cd_time_p)
                const next = end > BigInt(saved.paused_at_ms) ? end + delta : end
                ensure(next <= 0xffffffffffffffffn, 'Hero cooldown deadline overflow', ErrorCode.GameConfig)
                return [id, { ...current, cd_time_p: String(next) }]
            }),
        )
    }
    const next = { ...saved, actors }
    delete next.paused_at_ms
    c.state.combat.heroCooldowns = next
}
export function publishHeroCooldowns(c) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return 0
    const saved = ledger(c)
    if (!saved) return 0
    const nowMs = c.arena_now_ms ?? c.now * 1000
    ensure(uint(nowMs), 'Hero cooldown sync anchor is malformed', ErrorCode.GameConfig)
    const manager = activeFormationManager(c.state),
        group = manager?.groups.find((g) => g.id === manager.cur_group),
        known = new Map([...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)].map((h) => [h.guid, h])),
        pets = new Map([...c.state.pets, ...temporaryPets(c.state)].map((pet) => [pet.guid, pet])),
        shift = saved.paused_at_ms === undefined ? 0n : BigInt(Math.max(0, nowMs - saved.paused_at_ms))
    let count = 0
    for (const guid of new Set((group?.heros ?? []).flatMap((s) => [s.hero_id, s.pet_id]))) {
        if (!saved.actors[guid] || (!known.has(guid) && !pets.has(guid))) continue
        const bindings = known.has(guid)
            ? heroSkillSlotBindings(c.tables, c.state, known.get(guid))
            : petBindings(c, pets.get(guid))
        if (!bindings) continue
        const skill_info = []
        for (const value of Object.values(saved.actors[guid])) {
            const current = row(value)
            if (!bindings.has(current.skill_id) || arenaSkillLogic(c.tables, current.skill_id)?.coolDownCount !== 0)
                continue
            const end = BigInt(current.cd_time_p),
                adjusted = end + (saved.paused_at_ms !== undefined && end > BigInt(saved.paused_at_ms) ? shift : 0n),
                ready = adjusted <= BigInt(nowMs)
            ensure(adjusted <= 0xffffffffffffffffn, 'Hero cooldown sync overflow', ErrorCode.GameConfig)
            skill_info.push({
                ...current,
                ...(ready ? { begin_time: '0', cd_time_p: '0', cd: 0 } : { cd_time_p: String(adjusted) }),
                segment: 0,
            })
        }
        if (skill_info.length) {
            // Current060007cc consumes cdTimeP/segment; forceFlush would also
            // clear unrelated charge and shared-CD caches, so keep it false.
            c.push('CSProtoSkillChgNtf', { guid, force_flush: false, skill_info })
            count++
        }
    }
    return count
}
