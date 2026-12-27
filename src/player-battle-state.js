import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readFormationManager } from './trial-actors.js'
import { petView } from './roster-draft.js'
import { linkedPets } from './roster-index.js'

const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
function identity(value) {
    ensure(
        typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value)),
        'Malformed battle relation identity',
        ErrorCode.GameConfig,
    )
    const text = String(value)
    ensure(
        /^[1-9][0-9]*$/.test(text) && BigInt(text) < 1n << 64n,
        'Malformed battle relation identity',
        ErrorCode.GameConfig,
    )
    return text
}
function nodes(value, wire = false) {
    if (value === undefined) return []
    ensure(object(value), 'Malformed battle relation graph', ErrorCode.GameConfig)
    return Object.entries(value).map(([key, node]) => {
        ensure(
            object(node) && identity(node.id) === identity(key),
            'Malformed battle relation node',
            ErrorCode.GameConfig,
        )
        const objects = node.target_obj_ids ?? [],
            players = node.player_obj_ids ?? []
        ensure(
            Array.isArray(objects) &&
                Array.isArray(players) &&
                objects.length <= 256 &&
                players.length <= 64 &&
                players.every((id) => Number.isInteger(id) && id > 0 && id <= 0xffffffff),
            'Malformed battle relation edges',
            ErrorCode.GameConfig,
        )
        const targets = objects.map(identity)
        return wire
            ? { id: key, target_obj_ids: targets, player_obj_ids: players.slice() }
            : { id: key, objects: targets, players: players.map(String) }
    })
}

// BattleParser.OnSocket_10808 replaces both relation maps. Only a full
// destination entry should clear the old scene, even when no edges remain.
export function worldHatredSnapshot(state) {
    const battle = state.combat
    const graph = battle?.map_id === state.world.map_id ? readDraftField(battle, 'hatred') : undefined
    ensure(graph === undefined || object(graph), 'Malformed battle relation graph', ErrorCode.GameConfig)
    return { obj_info: nodes(graph?.objects, true), player_info: nodes(graph?.players, true) }
}

function playerRelations(state, includeBoundPets = true) {
    const graph = state.combat && readDraftField(state.combat, 'hatred')
    if (graph === undefined) return null
    ensure(object(graph), 'Malformed battle relation graph', ErrorCode.GameConfig)
    const player = identity(readDraftField(state.player, 'basic_info').id),
        manager = readFormationManager(state),
        formation = manager?.groups?.find((entry) => entry.id === manager.cur_group),
        owned = new Set([player])
    for (const entry of formation?.heros ?? [])
        for (const id of [entry.hero_id, entry.pet_id]) if (id && id !== '0') owned.add(identity(id))
    if (formation?.control && formation.control !== '0') owned.add(identity(formation.control))
    for (const pet of includeBoundPets ? linkedPets(petView(state) ?? []) : [])
        if (pet.hero_id && pet.hero_id !== '0' && owned.has(String(pet.hero_id))) owned.add(identity(pet.guid))
    const belongs = (initial) => {
        let id = initial
        const seen = new Set()
        // GetFightSetInfoByEntity0600e42e/0600e42f follows summon/bullet owners with a
        // native recursion guard. Cycles/missing owners cannot invent a player.
        for (let depth = 0; depth < 5 && id && id !== '0' && !seen.has(id); depth++) {
            if (owned.has(id)) return true
            seen.add(id)
            id = String(state.combat?.summons?.[id]?.owner_id ?? state.combat?.bullets?.[id]?.unit_id ?? '0')
        }
        return false
    }
    const players = nodes(graph.players),
        objects = nodes(graph.objects)
    return { player, belongs, players, objects }
}

// Concrete actors connected to the current player, not a global in-battle
// boolean. Current-formation mode avoids scanning all stored pet instances.
export function playerBattleRelationTargets(state) {
    if (state.combat?.map_id !== state.world.map_id) return new Set()
    const context = playerRelations(state, false),
        targets = new Set()
    if (!context) return targets
    const { player, belongs, players, objects } = context
    for (const node of players)
        if (node.id === player || node.players.includes(player))
            for (const id of node.objects) if (!belongs(id)) targets.add(id)
    for (const node of objects) {
        if (!belongs(node.id) && (node.players.includes(player) || node.objects.some(belongs))) targets.add(node.id)
        if (belongs(node.id)) for (const id of node.objects) if (!belongs(id)) targets.add(id)
    }
    return targets
}

// Current1.0 BattleManager.IsInBattle0600e383 -> BattleRelationUtil0600e432:
// the player's FightSet UUID is the account/player ID, not its current hero.
// 10805/10806 are the existing authoritative relation-delta receivers. Do not
// infer combat from a cast, recent damage, nearby enemies or nonempty entities.
export function playerIsInBattle(state) {
    const battle = state.combat
    if (!battle || battle.map_id !== state.world.map_id) return false
    const arena = battle.npcDuel,
        campaign = state.multiCampaign
    // Current arena scene/loaded-field lifecycle; this is not a test for every
    // dungeon being a battle. Result/loading-only scenes do not imply combat.
    if (
        arena?.map_id === state.world.map_id &&
        arena.entities_sent === true &&
        !arena.result &&
        campaign?.map_id === state.world.map_id &&
        [3, 4, 6].includes(campaign.arena_status)
    )
        return true
    const context = playerRelations(state)
    if (!context) return false
    const { player, belongs, players, objects } = context
    for (const node of players) {
        if (node.id === player && (node.objects.some((id) => !belongs(id)) || node.players.some((id) => id !== player)))
            return true
        if (node.id !== player && (node.players.includes(player) || node.objects.some(belongs))) return true
    }
    return objects.some((node) => !belongs(node.id) && (node.players.includes(player) || node.objects.some(belongs)))
}

export function requirePlayerOutOfBattle(c, prohibitId) {
    if (playerIsInBattle(c.state)) prohibitInFight(c, prohibitId)
}

// LOCAL 6548: GetPetEntity's creation flags are client-only. Use a direct
// hostile edge for this owned instance, never the whole party or species.
export function requirePetOutOfBattle(c, petGuid, prohibitId) {
    const state = c.state
    if (!state.combat || state.combat.map_id !== state.world.map_id) return
    const graph = playerRelations(state, false)
    if (!graph) return
    const pet = identity(petGuid)
    const foreign = (id) => id !== pet && !graph.belongs(id)
    const engaged =
        graph.objects.some((node) =>
            node.id === pet
                ? node.objects.some(foreign) || node.players.some((id) => id !== graph.player)
                : node.objects.includes(pet) && foreign(node.id),
        ) || graph.players.some((node) => node.id !== graph.player && node.objects.includes(pet))
    if (engaged) prohibitInFight(c, prohibitId)
}

export function prohibitInFight(c, prohibitId) {
    const rule = c.tables.find('fight_prohibit', prohibitId)
    ensure(
        rule && typeof rule.words === 'string' && rule.words.length > 0,
        'Fight prohibition configuration unavailable',
        ErrorCode.GameConfig,
    )
    ensure(false, rule.words, ErrorCode.PlayerInFight)
}
