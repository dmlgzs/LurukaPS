import { petView } from './roster-draft.js'
import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/pet-defeat-policy.json' with { type: 'json' }
import { activeFormationManager, temporaryPets } from './trial-actors.js'

const maximum = (1n << 64n) - 1n,
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    warned = new Set()
const enabled = () =>
    policy.version === 1 &&
    policy.enabled === true &&
    policy.condition === 13085 &&
    policy.model === 'accepted-active-companion-fall-v1' &&
    policy.event === 'accepted-negative-hurt-alive-positive-hp-to-zero' &&
    policy.includeActiveTrials === true &&
    policy.historyBackfill === false &&
    Array.isArray(policy.scopes) &&
    policy.scopes.length === 2 &&
    policy.scopes.includes('normal-formation') &&
    policy.scopes.includes('abyss-formation')
function warn(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn('[pet-defeat] ' + JSON.stringify({ reason, action: 'keep-gameplay-no-invented-fall' }))
}
function progress(state) {
    const row = state.petDefeatProgress
    if (row === undefined) return { version: 1, count: '0', revision: 0 }
    if (
        !object(row) ||
        row.version !== 1 ||
        !uint(row.revision) ||
        typeof row.count !== 'string' ||
        !/^(0|[1-9]\d{0,19})$/.test(row.count) ||
        BigInt(row.count) > maximum
    ) {
        warn('invalid-committed-count')
        return null
    }
    return row
}
export function petDefeatRule(tables, tokens) {
    const row = tables.find('common_condition', 13085)
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 13085 &&
        tokens[1] === 0 &&
        tokens[2] > 0 &&
        row?.name === 'PetDie' &&
        row.type === 0
    )
}
export function petDefeatValue(tables, state, tokens, facts = new Map()) {
    if (!petDefeatRule(tables, tokens)) return null
    const key = 'pet-defeat-progress'
    if (!facts.has(key)) {
        const saved = progress(state),
            count = saved && BigInt(saved.count)
        facts.set(key, count === null ? null : Number(count > 0xffffffffn ? 0xffffffffn : count))
    }
    return facts.get(key)
}
export function recordPetDefeat(c, { actorId, previousHp, hp, delta, wasDown = false, hurt, lifecycle }) {
    if (
        !enabled() ||
        wasDown ||
        !(previousHp > 0 && hp === 0 && Number.isSafeInteger(delta) && delta < 0) ||
        !hurt ||
        hurt.hp_change !== delta ||
        hurt.tar_id !== actorId ||
        !/^[1-9]\d{0,19}$/.test(actorId) ||
        BigInt(actorId) > maximum ||
        c.state.sharedTeamRun ||
        c.state.combat?.npcDuel
    )
        return false
    const kind = Number(BigInt(actorId) >> 56n),
        run = c.state.abyssRun,
        abyss = lifecycle === 'abyss-formation' && kind === 31 && run?.map_id === c.state.world.map_id,
        normal = lifecycle === 'normal-formation' && [2, 9].includes(kind),
        pet = abyss
            ? run.pets.find((p) => p.guid === actorId)
            : normal
              ? [...petView(c.state), ...temporaryPets(c.state)].find((p) => p.guid === actorId)
              : null,
        manager = activeFormationManager(c.state),
        group = manager?.groups.find((g) => g.id === manager.cur_group)
    if (
        !pet ||
        !c.tables.find('pet', pet.config_id) ||
        !group?.heros.some((h) => h.hero_id && h.hero_id !== '0' && h.pet_id === actorId)
    )
        return false
    const saved = progress(c.state)
    if (!saved) return false
    const count = BigInt(saved.count)
    if (count === maximum) {
        warn('counter-exhausted')
        return false
    }
    markAchievementSource(c.state, 'pet-defeat')
    c.state.petDefeatProgress = {
        version: 1,
        count: String(count + 1n),
        revision: (saved.revision + 1) >>> 0,
        last: {
            actor_id: actorId,
            source_guid: pet.source_guid ?? actorId,
            pet_id: pet.config_id,
            lifecycle,
            map_id: c.state.world.map_id,
            source_id: hurt.from_id,
            damage_index: hurt.dmg_inc_id ?? 0,
            time: c.now,
        },
    }
    return true
}
