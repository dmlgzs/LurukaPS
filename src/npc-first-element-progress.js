import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/npc-first-element-policy.json' with { type: 'json' }
import { arenaElementRestraintType } from './npc-kibo-damage-amounts.js'
import { arenaMillis } from './npc-kibo-time.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    object = (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[npc-first-element] ' + JSON.stringify({ reason, action: 'start-match-skip-unproven-first-statistic' }),
        )
    } catch {}
}
const enabled = () =>
    policy.version === 1 &&
    policy.origin === 'LOCAL' &&
    policy.officiallyVerified === false &&
    policy.enabled === true &&
    policy.condition === 15062 &&
    policy.scope === 'current-npc-pve-type1-mode1' &&
    policy.source === 'both-accepted-first-pets-deployed-after-entry-presentation' &&
    policy.relation === 'independent-positive-native-restraint-classes-in-each-direction' &&
    policy.elements === 'current-admitted-pet-config-element-sets' &&
    policy.history === 'new-first-deployments-only'
function elements(value) {
    const rows = Array.isArray(value)
        ? value
        : typeof value === 'string' && value.trim()
          ? value.split('|').map(Number)
          : null
    return rows?.length && rows.every((n) => uint(n) && n <= 31) ? [...new Set(rows)].sort((a, b) => a - b) : null
}
export function npcFirstElementDirections(tables, own, other) {
    const a = elements(own),
        b = elements(other)
    if (!a || !b) return null
    const forward = a.map((element) => arenaElementRestraintType(tables, element, b)),
        reverse = b.map((element) => arenaElementRestraintType(tables, element, a))
    if ([...forward, ...reverse].some((kind) => kind === null)) return null
    const modes = []
    if (forward.some((kind) => kind === 1 || kind === 2)) modes.push(1)
    if (reverse.some((kind) => kind === 1 || kind === 2)) modes.push(2)
    return modes
}
function progress(state) {
    const owner = state.player?.basic_info?.id,
        root = state.npcFirstElementProgress
    if (!uint(owner) || !owner) return null
    if (root === undefined) return { version: 1, ownerId: owner, flags: { 1: false, 2: false }, revision: 0 }
    if (
        !object(root) ||
        root.version !== 1 ||
        root.ownerId !== owner ||
        !object(root.flags) ||
        Object.keys(root.flags).length !== 2 ||
        typeof root.flags[1] !== 'boolean' ||
        typeof root.flags[2] !== 'boolean' ||
        root.revision !== Number(root.flags[1]) + Number(root.flags[2])
    ) {
        diagnose('invalid-committed-first-directions')
        return null
    }
    return root
}
export function npcFirstElementRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 15062 &&
        [1, 2].includes(tokens[1]) &&
        tables.find('common_condition', 15062)?.name === 'KiboDuelElementFirst'
    )
}
export function npcFirstElementValue(tables, state, tokens, facts = new Map()) {
    if (!npcFirstElementRule(tables, tokens)) return null
    const key = 'accepted-npc-first-element-directions'
    if (!facts.has(key)) facts.set(key, progress(state))
    const root = facts.get(key)
    return root ? Number(root.flags[tokens[1]]) : null
}
export function recordNpcFirstElement(c, first, enemyFirst) {
    if (!enabled() || c.state.sharedTeamRun) return false
    try {
        const run = c.state.combat?.npcDuel,
            campaign = c.state.multiCampaign,
            duel = c.tables.find('kibo_duel', run?.duel_id)
        if (
            !run ||
            run.result ||
            run.map_id !== c.state.world.map_id ||
            campaign?.arena_status !== 4 ||
            campaign.duel_id !== run.duel_id ||
            campaign.start_time !== run.start_time ||
            duel?.type !== 1 ||
            duel.duelMode !== 1
        )
            return false
        if (run.firstElementReceipt !== undefined) return false
        const self = run.actors[first?.uuid],
            opponent = run.actors[enemyFirst?.uuid],
            profiles = run.formation_snapshot?.pet_guids?.filter((p) => p.guid === self?.source_guid),
            enemyProfiles = run.enemy_attributes?.infos?.filter((p) => p.pet_guid?.guid === opponent?.source_guid)
        if (
            !uint(run.generation) ||
            !run.generation ||
            !Number.isFinite(run.regular_started_at) ||
            !Number.isFinite(run.intro_completed_at) ||
            !c.state.kiboDuelLoadingCompleteAt ||
            self?.camp !== 1 ||
            opponent?.camp !== 2 ||
            self.source_guid !== c.state.kiboDuelFirstGuid ||
            profiles?.length !== 1 ||
            run.formation_snapshot.duel_id !== duel.id ||
            enemyProfiles?.length !== 1 ||
            enemyProfiles[0].pet_conf_id !== opponent.config_id ||
            run.in_fight[self.uuid]?.first !== true ||
            run.in_fight[opponent.uuid]?.first !== true ||
            !(c.state.combat.entities[self.uuid]?.hp > 0) ||
            !(c.state.combat.entities[opponent.uuid]?.hp > 0)
        ) {
            diagnose('unverifiable-deployed-first-pair')
            return false
        }
        const own = elements(c.tables.find('pet', self.config_id)?.element),
            other = elements(c.tables.find('pet', opponent.config_id)?.element),
            modes = npcFirstElementDirections(c.tables, own, other),
            old = progress(c.state)
        if (!modes || !old) {
            diagnose('unavailable-first-element-source')
            return false
        }
        c.state.combat.npcDuel = {
            ...run,
            firstElementReceipt: {
                version: 1,
                generation: run.generation,
                duelId: duel.id,
                atMs: arenaMillis(c),
                self: { uuid: self.uuid, sourceGuid: self.source_guid, configId: self.config_id, elements: own },
                opponent: {
                    uuid: opponent.uuid,
                    sourceGuid: opponent.source_guid,
                    configId: opponent.config_id,
                    elements: other,
                },
                modes,
            },
        }
        const flags = { ...old.flags }
        for (const mode of modes) flags[mode] = true
        const revision = Number(flags[1]) + Number(flags[2])
        if (revision === old.revision) return false
        markAchievementSource(c.state, 'npc-first-element')
        c.state.npcFirstElementProgress = { ...old, flags, revision }
        return true
    } catch {
        diagnose('first-element-source-unavailable')
        return false
    }
}
