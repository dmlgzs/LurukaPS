import policy from '../configs/world-boss-no-damage-policy.json' with { type: 'json' }
import { playerBattleRelationTargets } from './player-battle-state.js'
import { enemyDefinition } from './enemy-state.js'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { selectedWorldDifficulty } from './world-difficulty-catalogue.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    maximum = 0xffffffffffffffffn,
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[world-boss-no-damage] ' + JSON.stringify({ reason, action: 'preserve-battle-skip-unproven-statistic' }),
        )
    } catch {}
}
export function worldBossNoDamageEnabled() {
    return (
        policy.version === 1 &&
        policy.enabled === true &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.userApproved === true &&
        policy.condition === 15049 &&
        policy.selector === 1 &&
        policy.start === 'confirmed-player-boss-hatred-edge' &&
        policy.subjects === 'current-formation-heroes-only' &&
        policy.damage === 'accepted-actual-hp-loss-from-any-source' &&
        policy.shield === 'fully-absorbed-without-hp-loss-does-not-fail' &&
        JSON.stringify(policy.interruptions) === '["leave-battle","change-scene","reconnect"]' &&
        policy.history === 'new-complete-engagements-only'
    )
}
function scope(c) {
    const battle = c.state.combat,
        map = c.state.world.map_id,
        session = c.combatSessionId ?? c.connectionKey
    if (
        !worldBossNoDamageEnabled() ||
        c.state.sharedTeamRun ||
        battle?.npcDuel ||
        battle?.map_id !== map ||
        c.tables.find('world_city', map)?.type !== 1 ||
        typeof session !== 'string' ||
        !session ||
        !uint(battle.runtimeEpoch) ||
        !battle.runtimeEpoch
    )
        return null
    return { map, runtime: battle.runtimeEpoch, session }
}
function abort(c) {
    if (c.state.combat) delete c.state.combat.noDamageBossAttempts
}
function currentHeroes(state) {
    const manager = activeFormationManager(state),
        group = manager?.groups.find((row) => row.id === manager.cur_group)
    if (!Array.isArray(group?.heros)) return null
    const available = new Set([...state.player.heros_info.heros, ...temporaryHeroes(state)].map((hero) => hero.guid)),
        ids = group.heros.map((row) => row.hero_id).filter((id) => id && id !== '0')
    return ids.length && ids.every((id) => available.has(id)) ? new Set(ids) : null
}
function attempts(c) {
    const identity = scope(c)
    if (!identity) {
        abort(c)
        return null
    }
    const root = c.state.combat.noDamageBossAttempts
    if (!root || root.map !== identity.map || root.runtime !== identity.runtime || root.session !== identity.session)
        return { version: 1, ...identity, active: {} }
    if (
        root.version !== 1 ||
        !object(root.active) ||
        Object.keys(root.active).length > 64 ||
        !Object.entries(root.active).every(
            ([id, row]) =>
                row &&
                row.id === id &&
                /^[1-9]\d{0,19}$/.test(id) &&
                BigInt(id) <= maximum &&
                uint(row.pack) &&
                row.pack > 0 &&
                uint(row.enemy) &&
                row.enemy > 0 &&
                uint(row.generation) &&
                typeof row.clean === 'boolean',
        )
    ) {
        diagnose('invalid-current-attempts')
        abort(c)
        return null
    }
    return root
}
function boss(c, id, live = true) {
    const definition = enemyDefinition(c.tables, c.state, id),
        pack = c.tables.find('enemy_pack', definition?.pack_id),
        saved = c.state.combat.entities[id]
    if (
        !definition ||
        definition.npc_duel ||
        pack?.ECampType === 2 ||
        pack?.specialCreateType === 1 ||
        (pack?.enemyId || pack?.id) !== definition.config_id ||
        c.tables.find('enemy', definition.config_id)?.enemyType !== 1 ||
        saved?.captured ||
        (live && saved?.hp === 0)
    )
        return null
    return { definition, saved, generation: c.state.combat.enemyActivations?.[combatEnemyRoot(id)]?.generation ?? 0 }
}
function matches(c, row, live = true) {
    const current = boss(c, row.id, live)
    return (
        current &&
        current.definition.pack_id === row.pack &&
        current.definition.config_id === row.enemy &&
        (!row.generation || current.generation === row.generation)
    )
}
export function noDamageBossRelationSnapshot(c) {
    try {
        return scope(c) ? playerBattleRelationTargets(c.state) : null
    } catch {
        diagnose('relation-source-unavailable')
        abort(c)
        return null
    }
}
export function observeNoDamageBossRelations(c, before) {
    if (!before) return
    try {
        const root = attempts(c),
            after = playerBattleRelationTargets(c.state)
        if (!root) return
        if (!currentHeroes(c.state)) {
            abort(c)
            return
        }
        const active = Object.fromEntries(
            Object.entries(root.active).filter(([id, row]) => before.has(id) && after.has(id) && matches(c, row)),
        )
        for (const id of after) {
            if (before.has(id) || active[id]) continue
            const current = boss(c, id)
            if (!current) continue
            if (Object.keys(active).length >= 64) {
                diagnose('attempt-capacity-exhausted')
                break
            }
            active[id] = {
                id,
                pack: current.definition.pack_id,
                enemy: current.definition.config_id,
                generation: current.generation,
                clean: true,
            }
        }
        c.state.combat.noDamageBossAttempts = { ...root, active }
    } catch {
        diagnose('relation-attempt-unavailable')
        abort(c)
    }
}
// Called once at report entry. Never opens an attempt from damage or from
// an already-connected relation restored by reconnect.
export function noDamageHeroLossObserver(c) {
    let heroes
    try {
        const root = attempts(c)
        if (!root || !Object.keys(root.active).length) return () => {}
        heroes = currentHeroes(c.state)
        if (!heroes) {
            abort(c)
            return () => {}
        }
        const connected = playerBattleRelationTargets(c.state),
            active = Object.fromEntries(
                Object.entries(root.active).filter(([id, row]) => connected.has(id) && matches(c, row)),
            )
        c.state.combat.noDamageBossAttempts = { ...root, active }
    } catch {
        diagnose('report-attempt-unavailable')
        abort(c)
        return () => {}
    }
    return (id, before, after) => {
        if (!(after < before)) return
        try {
            const root = attempts(c)
            if (!root || !Object.values(root.active).some((row) => row.clean)) return
            if (!heroes.has(id)) return
            c.state.combat.noDamageBossAttempts = {
                ...root,
                active: Object.fromEntries(
                    Object.entries(root.active).map(([key, row]) => [key, row.clean ? { ...row, clean: false } : row]),
                ),
            }
        } catch {
            diagnose('hero-hp-source-unavailable')
            abort(c)
        }
    }
}
function progress(state) {
    const ownerId = state.player.basic_info.id,
        row = state.worldBossNoDamageProgress
    if (row === undefined) return { version: 1, ownerId, revision: 0, counts: {} }
    if (
        !row ||
        row.version !== 1 ||
        row.ownerId !== ownerId ||
        !Number.isSafeInteger(row.revision) ||
        row.revision < 0 ||
        !object(row.counts) ||
        !Object.entries(row.counts).every(
            ([key, count]) =>
                /^[1-9]\d*:[1-9]\d*:1:[1-9]\d*$/.test(key) &&
                key.split(':').map(Number).every(uint) &&
                typeof count === 'string' &&
                /^(0|[1-9]\d{0,19})$/.test(count) &&
                BigInt(count) <= maximum,
        )
    ) {
        diagnose('invalid-committed-no-damage-counts')
        return null
    }
    return row
}
export function worldBossNoDamageValue(state, tokens, facts) {
    const [, , difficulty, map, type, enemy] = tokens,
        key = `world-boss-no-damage:${difficulty}:${map}:${type}:${enemy}`
    if (!facts.has(key)) {
        const root = progress(state)
        if (!root) return null
        let total = 0n
        for (const [key, count] of Object.entries(root.counts)) {
            const [savedMap, savedDifficulty, savedType, savedEnemy] = key.split(':').map(Number)
            if (
                (!map || map === savedMap) &&
                savedDifficulty >= difficulty &&
                savedType === type &&
                (!enemy || enemy === savedEnemy)
            )
                total += BigInt(count)
        }
        facts.set(key, Number(total > 0xffffffffn ? 0xffffffffn : total))
    }
    return facts.get(key)
}
// Settle after all hurt rows: a hero loss after the lethal row in the same
// report must still invalidate this engagement before any success is saved.
export function settleNoDamageBossDeaths(c, dead) {
    if (!dead.size) return false
    try {
        const root = attempts(c)
        if (!root) return false
        const active = { ...root.active },
            counts = [],
            connected = playerBattleRelationTargets(c.state)
        for (const id of dead) {
            const row = active[id]
            delete active[id]
            const saved = c.state.combat.entities[id]
            if (
                row?.clean &&
                connected.has(id) &&
                matches(c, row, false) &&
                saved?.hp === 0 &&
                saved.alive_state === 1 &&
                !saved.captured
            ) {
                const difficulty = selectedWorldDifficulty(c.tables, c.state, c.state.world.map_id)
                if (uint(difficulty) && difficulty > 0)
                    counts.push(`${c.state.world.map_id}:${difficulty}:1:${row.enemy}`)
            }
        }
        c.state.combat.noDamageBossAttempts = { ...root, active }
        if (!counts.length) return false
        const old = progress(c.state)
        if (!old || old.revision === Number.MAX_SAFE_INTEGER) return false
        const next = { ...old.counts }
        let changed = false
        for (const key of counts) {
            const before = BigInt(next[key] ?? '0')
            if (before < maximum) {
                next[key] = String(before + 1n)
                changed = true
            }
        }
        if (changed) c.state.worldBossNoDamageProgress = { ...old, revision: old.revision + 1, counts: next }
        return changed
    } catch {
        diagnose('death-source-unavailable')
        abort(c)
        return false
    }
}
