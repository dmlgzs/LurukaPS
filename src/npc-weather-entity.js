import contract from '../configs/npc-weather-entity-contract.json' with { type: 'json' }
import { worldItemServerSpawner } from './world-object-aoi.js'
import { GameError } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const positive = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff
let warned = false

export function npcWeatherEntityGuid(tables, state) {
    if (
        contract.version !== 1 ||
        !positive(contract.objectId) ||
        contract.guidKind !== 26 ||
        !positive(state.world?.map_id)
    )
        return null
    try {
        const row = tables.find('worldmap_' + state.world.map_id, contract.objectId)
        if (!row || row.cityId !== state.world.map_id || !worldItemServerSpawner(tables, row.spawnerId)) return null
        return ((BigInt(contract.guidKind) << 56n) | BigInt(row.id)).toString()
    } catch (error) {
        if (
            error?.code !== 'ENOENT' &&
            (!(error instanceof GameError) || ![ErrorCode.GameConfig, ErrorCode.SpawnerConfIsNull].includes(error.code))
        )
            throw error
        if (!warned) {
            warned = true
            try {
                console.warn(
                    '[npc-weather-entity] Current map weather world-item source unavailable; no identity inferred',
                )
            } catch {
                /* Optional evidence logging cannot interrupt combat. */
            }
        }
        return null
    }
}

// Scope the observed zero-skill Parse to this actual arena instance. This
// provider neither grants roster membership nor guesses weather attributes.
export function npcWeatherSource(c) {
    const run = c.state.combat?.npcDuel,
        owner = c.state.player?.basic_info?.id
    if (
        !run ||
        run.result ||
        run.entities_sent === false ||
        run.map_id !== c.state.world?.map_id ||
        ![owner, run.map_id, run.duel_id, run.generation].every(positive)
    )
        return null
    const executor = npcWeatherEntityGuid(c.tables, c.state)
    return executor
        ? {
              version: 1,
              owner_id: owner,
              map_id: run.map_id,
              duel_id: run.duel_id,
              generation: run.generation,
              origin_epoch: run.origin_epoch ?? 0,
              executor,
          }
        : null
}

export function matchesNpcWeatherSource(c, saved) {
    const current = npcWeatherSource(c)
    return !!current && !!saved && Object.keys(current).every((key) => current[key] === saved[key])
}
