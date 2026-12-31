import { readDraftField } from './dirty-rows.js'
import { matchesHeroSkillEvidence } from './hero-skill-evidence.js'
import { heroSkillFilter, petSkillSlotBindings } from './battle.js'
import { readFormationManager, temporaryHeroes, temporaryPets } from './trial-actors.js'
import { findActor } from './roster-index.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'
import { sceneModePayload } from './scene-mode.js'
import { boundedSet } from './combat-state.js'
import { replaceCooldown } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { petView, heroView } from './roster-draft.js'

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
    const saved =
        c.state.combat?.map_id === c.state.world.map_id ? readDraftField(c.state.combat, 'heroCooldowns') : undefined
    if (saved === undefined) return null
    ensure(
        object(saved) &&
            saved.version === 1 &&
            object(saved.actors) &&
            Object.keys(saved.actors).length <= 64 &&
            (saved.pending_charges === undefined ||
                (object(saved.pending_charges) && Object.keys(saved.pending_charges).length <= 64)) &&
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
            value.cd <= 0xffffffff &&
            (value.window_ms === undefined ||
                (uint(value.window_ms) &&
                    value.window_ms > 0 &&
                    value.window_ms <= 0xffffffff &&
                    value.charge_count !== undefined)) &&
            (value.charge_count === undefined ||
                (uint(value.charge_count) &&
                    uint(value.charge_max) &&
                    value.charge_max > 0 &&
                    value.charge_count < value.charge_max &&
                    value.cd > 0)),
        'Hero cooldown record is malformed',
        ErrorCode.GameConfig,
    )
    return value
}

// Keep the accepted client's deadline separately from the running animation.
// Charged records additionally retain the next recharge boundary. A cast's
// reported begin+duration is NOT necessarily that boundary after a second use.
export function recordHeroCooldown(c, hero, request, proof) {
    if (!matchesHeroSkillEvidence(proof, c, hero, request)) return false
    return recordCooldown(c, hero.guid, request)
}

export function recordPetCooldown(c, pet, request) {
    if (!pet || c.state.sharedTeamRun || c.state.combat?.npcDuel) return false
    const riding = c.state.world.status === 1 && c.state.world.mount === pet.guid && ownedPetMount(c, pet)
    if (!riding) {
        const manager = readFormationManager(c.state),
            group = manager?.groups.find((g) => g.id === manager.cur_group)
        if (!group?.heros.some((slot) => slot.pet_id === pet.guid && slot.hero_id !== '0')) return false
    }
    const slots = (riding ? mountBindings(c, pet) : petBindings(c, pet))?.get(request.skill?.skill_id)
    const bound = slots?.size && (!request.skill.slot || slots.has(request.skill.slot))
    const recorded = bound ? recordCooldown(c, pet.guid, request) : false
    // A mounted entity can cast its passive before its first attribute report.
    // Use the cast as a readiness signal only, never as a new skill binding.
    if (riding && c.state.combat?.heroCooldowns?.pending_charges?.[pet.guid]) {
        const passive =
            request.verify_info?.source_type === 2 &&
            !request.skill.slot &&
            arenaSkillLogic(c.tables, request.skill.skill_id)?.skillLogicType === 6 // DataPropertyUtility.IsMountPassiveSkill
        if (recorded || passive) publishReadyChargeCooldowns(c, [pet.guid])
    }
    return recorded
}

function ownedPetMount(c, pet) {
    return (
        pet?.type === 1 &&
        !pet.trial &&
        !pet.trail &&
        !pet.is_trial &&
        !pet.abyss &&
        c.tables.find('mount', pet.config_id)
    )
}

function mountBindings(c, pet) {
    return petBindings(c, pet, true)
}

function petBindings(c, pet, riding = false) {
    try {
        return petSkillSlotBindings(c.tables, c.state, pet, riding)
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
    // Negative hints are externally replenished. A positive hint is a
    // first-cast window, not a sequence of individual recharge periods.
    const charged = logic?.coolDownCount > 0 && uint(logic.coolDownHint) && logic.coolDownHint <= 0xffffffff
    if (logic?.coolDownCount !== 0 && !charged) return false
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
        base = saved.actors[guid],
        previous = base?.[skill.skill_id]
    if (previous && BigInt(row(previous).begin_time) >= BigInt(begin)) return false
    const next = {
        skill_id: skill.skill_id,
        begin_time: begin,
        cd_time_p: end,
        cd: Number(BigInt(end) - BigInt(begin)),
    }
    if (charged) {
        if (!uint(skill.segment) || skill.segment >= logic.coolDownCount || next.cd === 0) {
            diagnose('accepted-charge-has-no-supported-count')
            return false
        }
        next.charge_count = skill.segment
        next.charge_max = logic.coolDownCount
        const sameCycle = previous?.charge_max === next.charge_max && (previous.window_ms ?? 0) === logic.coolDownHint
        if (logic.coolDownHint > 0) {
            next.window_ms = logic.coolDownHint
            if (skill.segment > 0) {
                // CoolDown.Cast anchors the window at the first use. Only the
                // final use actually starts the 11100-reported cooldown.
                if (skill.segment === next.charge_max - 1) {
                    const until = BigInt(begin) + BigInt(next.window_ms)
                    if (until > 0xffffffffffffffffn) return false
                    next.cd_time_p = String(until)
                } else {
                    if (
                        !sameCycle ||
                        previous.charge_count <= skill.segment ||
                        BigInt(begin) > BigInt(previous.cd_time_p)
                    )
                        return false
                    next.cd_time_p = previous.cd_time_p
                }
            }
        } else {
            // Only a known full->one-used transition can establish the first
            // recharge boundary; do not invent a phase for legacy partial data.
            const prior = sameCycle ? projectCharge(previous, BigInt(begin)) : null
            if (!prior && skill.segment !== logic.coolDownCount - 1) {
                diagnose('accepted-charge-has-no-recharge-origin')
                return false
            }
            if (prior && prior.segment < logic.coolDownCount) next.cd_time_p = prior.cd_time_p
        }
    }
    const skills = previous ? replaceCooldown(base, skill.skill_id, next) : { ...base }
    if (!previous) boundedSet(skills, skill.skill_id, next, 128)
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
    if (pausable && readDraftField(c.state.world, 'pause')?.operate) {
        if (saved.paused_at_ms === undefined) c.state.combat.heroCooldowns = { ...saved, paused_at_ms: nowMs }
        return
    }
    if (saved.paused_at_ms === undefined) return
    c.state.combat.heroCooldowns = resumeCooldowns(saved, nowMs)
}
function resumeCooldowns(saved, nowMs) {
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
                // A charge record may already have crossed its first boundary
                // while later charges are still recovering. Shift the cycle,
                // not only a deadline that happens to remain in the future.
                const next = current.charge_count !== undefined || end > BigInt(saved.paused_at_ms) ? end + delta : end
                ensure(next <= 0xffffffffffffffffn, 'Hero cooldown deadline overflow', ErrorCode.GameConfig)
                return [id, { ...current, cd_time_p: String(next) }]
            }),
        )
    }
    const next = { ...saved, actors }
    delete next.paused_at_ms
    return next
}
// Native type1 replenishes one charge at each boundary, up to the table cap.
// Continue the most recently accepted duration; no guessed stat/CD formula.
function projectCharge(value, now) {
    const end = BigInt(value.cd_time_p),
        period = BigInt(value.cd)
    if (value.window_ms !== undefined) {
        // Native type 2 checks elapsed > hint on the next cast. During
        // the open window the button is usable, even with one use left.
        if (value.charge_count > 0 && now <= end) return { segment: value.charge_count, cd_time_p: '0' }
        if (value.charge_count === 0 && now < end) return { segment: 0, cd_time_p: value.cd_time_p }
        return { segment: value.charge_max, cd_time_p: '0' }
    }
    const gained = now < end ? 0n : 1n + (now - end) / period
    const segment = value.charge_count + Number(gained > BigInt(value.charge_max) ? BigInt(value.charge_max) : gained)
    return segment >= value.charge_max
        ? { segment: value.charge_max, cd_time_p: '0' }
        : { segment, cd_time_p: String(end + gained * period) }
}

// The same actor can change between a formation pet and a mount. Unknown
// deadlines must not reset local skills. Charge skills need a warm entity.
export function publishMountCooldowns(c, guid) {
    if (!guid || guid === '0' || c.state.sharedTeamRun || c.state.combat?.npcDuel) return
    const pet = findActor(petView(c.state), guid)
    if (!ownedPetMount(c, pet)) return
    const bindings = mountBindings(c, pet)
    if (!bindings) return
    const saved = ledger(c)
    const nowMs = c.arena_now_ms ?? c.now * 1000
    const skill_info = []
    let deferCharges = false
    for (const id of bindings.keys()) {
        const logic = arenaSkillLogic(c.tables, id)
        const current = saved?.actors[guid]?.[id]
        if (logic?.coolDownCount !== 0) {
            if (
                c.state.world.mount === guid &&
                current?.charge_count !== undefined &&
                current.skill_id === id &&
                matchesCharge(logic, current)
            )
                deferCharges = true
            continue
        }
        if (current) {
            if (row(current).skill_id === id && current.charge_count === undefined)
                skill_info.push(projectCooldown(current, saved, nowMs))
        } else if (
            logic.coolDown === 0 &&
            logic.mountCoolDown === 0 &&
            logic.coolDownDefault === 0 &&
            logic.coolDownCountDefault === 0 &&
            logic.rndCoolDownMax === 0 &&
            logic.rndCoolDownDefaultMax === 0 &&
            logic.coolDownHint === 0
        ) {
            skill_info.push({ skill_id: id, begin_time: '0', cd: 0, cd_time_p: '0', segment: 0 })
        }
    }
    // Cold initialization can decrement a cached count. Wait for the new
    // entity, and discard any outstanding ride notice on dismount.
    if (saved && deferCharges !== (saved.pending_charges?.[guid] === true)) {
        const pending = { ...saved.pending_charges }
        if (deferCharges) boundedSet(pending, guid, true, 64)
        else delete pending[guid]
        savePending(c, saved, pending)
    }
    if (skill_info.length) c.pushBefore('CSProtoSkillChgNtf', { guid, force_flush: false, skill_info })
}

function matchesCharge(logic, current) {
    return logic?.coolDownHint === (current.window_ms ?? 0) && logic.coolDownCount === current.charge_max
}

function savePending(c, saved, pending) {
    const next = { ...saved }
    if (Object.keys(pending).length) next.pending_charges = pending
    else delete next.pending_charges
    c.state.combat.heroCooldowns = next
}

function projectCooldown(current, saved, nowMs) {
    const end = BigInt(current.cd_time_p)
    const adjusted =
        saved.paused_at_ms !== undefined && (current.charge_count !== undefined || end > BigInt(saved.paused_at_ms))
            ? end + BigInt(Math.max(0, nowMs - saved.paused_at_ms))
            : end
    ensure(adjusted <= 0xffffffffffffffffn, 'Hero cooldown sync overflow', ErrorCode.GameConfig)
    const charge =
        current.charge_count !== undefined
            ? projectCharge({ ...current, cd_time_p: String(adjusted) }, BigInt(nowMs))
            : null
    const deadline = charge?.cd_time_p ?? String(adjusted)
    const ready = deadline === '0' || BigInt(deadline) <= BigInt(nowMs)
    return {
        skill_id: current.skill_id,
        begin_time: ready ? '0' : current.begin_time,
        cd: ready ? 0 : current.cd,
        cd_time_p: ready ? '0' : deadline,
        segment: charge?.segment ?? 0,
    }
}

export function publishHeroCooldowns(c, trialSnapshots) {
    return publishCooldowns(c, undefined, trialSnapshots)
}

// Keep deadlines from the outgoing map only for the returning actors. A
// live charge window can have time left even when the next cast is ready.
export function dungeonReturnCooldowns(c, ids, saved = ledger(c)) {
    if (!saved) return
    const now = c.arena_now_ms ?? c.now * 1000
    const active = saved.paused_at_ms === undefined ? saved : resumeCooldowns(saved, now)
    const actors = {}
    for (const guid of ids) {
        const skills = active.actors[guid]
        if (!skills) continue
        for (const value of Object.values(skills)) {
            const current = row(value)
            if (
                current.charge_count === undefined
                    ? BigInt(current.cd_time_p) <= BigInt(now)
                    : projectCharge(current, BigInt(now)).segment >= current.charge_max
            )
                continue
            ;(actors[guid] ??= {})[current.skill_id] = current
        }
    }
    if (Object.keys(actors).length) return { version: 1, actors }
}

// Hero11904 and post-initialization attribute watchers are native warm signals.
// Never compensate a cold snapshot by adding one: warm10800 consumes it as-is.
export function publishReadyChargeCooldowns(c, ids) {
    const ready = ids instanceof Set ? ids : new Set([...ids].map(String))
    return ready.size ? publishCooldowns(c, ready) : 0
}

// The movement draft must detach combat iff a watcher can consume a notice.
// Ordinary movement and unrelated attribute updates never open the ledger.
export function pendingChargeActors(state, request) {
    const infos = request.attribute_list?.infos
    if (!infos?.length || (request.move_msg && request.move_msg.map_id !== state.world.map_id)) return
    const pending = state.combat?.heroCooldowns?.pending_charges
    if (!pending || state.combat.map_id !== state.world.map_id || state.sharedTeamRun || state.combat.npcDuel) return
    let actors
    for (let i = 0; i < Math.min(infos.length, 256); i++) {
        const info = infos[i]
        if (info.attributes?.length && pending[info.uuid] === true) (actors ??= new Set()).add(String(info.uuid))
    }
    return actors
}

function publishCooldowns(c, readyActors, trialSnapshots) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return 0
    const saved = ledger(c)
    if (!saved && !trialSnapshots?.size) return 0
    const nowMs = c.arena_now_ms ?? c.now * 1000
    ensure(uint(nowMs), 'Hero cooldown sync anchor is malformed', ErrorCode.GameConfig)
    const manager = readFormationManager(c.state),
        group = manager?.groups.find((g) => g.id === manager.cur_group)
    let pending
    let count = 0
    const actors = new Set((group?.heros ?? []).flatMap((s) => [s.hero_id, s.pet_id]))
    const mount = c.state.world.status === 1 ? c.state.world.mount : undefined
    if (mount && saved?.actors[mount] && (!readyActors || saved.pending_charges?.[mount])) actors.add(mount)
    for (const guid of actors) {
        if (readyActors && !readyActors.has(guid)) continue
        const initial = trialSnapshots?.get(guid)
        if (initial) {
            // A live cast during loading supersedes its cold template. Never
            // restore a consumed charge just because 9151 arrived late.
            const skill_info = initial.skill_info.map((skill) => {
                const current = saved?.actors[guid]?.[skill.skill_id]
                return current ? { ...skill, ...projectCooldown(row(current), saved, nowMs) } : skill
            })
            c.push('CSProtoSkillChgNtf', { ...initial, skill_info })
            if (saved?.pending_charges?.[guid]) {
                pending ??= { ...saved.pending_charges }
                delete pending[guid]
            }
            count++
            continue
        }
        if (!saved?.actors[guid]) continue
        const hero = findActor(temporaryHeroes(c.state), guid) ?? findActor(heroView(c.state), guid)
        const pet = hero ? undefined : (findActor(temporaryPets(c.state), guid) ?? findActor(petView(c.state), guid))
        if (!hero && !pet) continue
        const bindings = hero
            ? heroSkillFilter(c.tables, c.state, hero)
            : guid === mount && ownedPetMount(c, pet)
              ? mountBindings(c, pet)
              : petBindings(c, pet)
        if (!bindings) continue
        const skill_info = []
        for (const value of Object.values(saved.actors[guid])) {
            const current = row(value)
            if (!bindings.has(current.skill_id)) continue
            const logic = arenaSkillLogic(c.tables, current.skill_id),
                charged = current.charge_count !== undefined
            if (charged ? !matchesCharge(logic, current) : readyActors || logic?.coolDownCount !== 0) continue
            if (charged && !readyActors) {
                if (!(pending ?? saved.pending_charges)?.[guid])
                    boundedSet((pending ??= { ...saved.pending_charges }), guid, true, 64)
                continue
            }
            skill_info.push(projectCooldown(current, saved, nowMs))
        }
        if (skill_info.length) {
            // Current060007cc consumes cdTimeP/segment; forceFlush would also
            // clear unrelated charge and shared-CD caches, so keep it false.
            c.push('CSProtoSkillChgNtf', { guid, force_flush: false, skill_info })
            count++
        }
        if (readyActors && saved.pending_charges?.[guid]) {
            pending ??= { ...saved.pending_charges }
            delete pending[guid]
        }
    }
    if (pending) savePending(c, saved, pending)
    return count
}
