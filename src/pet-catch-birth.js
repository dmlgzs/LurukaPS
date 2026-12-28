import acquisition from '../configs/pet-acquisition-policy.json' with { type: 'json' }
import { worldDifficultyCatalogue, selectedWorldDifficulty } from './world-difficulty-catalogue.js'
import { worldEnemyBand } from './enemy-level-lookups.js'
import { rebornDoorEnemySource } from './reborn-door-source.js'
import { birthGenePoolIds } from './pet-birth-genes.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// A door's map has no independent difficulty selection. Match the actual
// registered actor and use its cycle, even after the outer map has advanced.
export function catchBirthSource(tables, state, { id, enemy }, customized, bands) {
    const worldActor = BigInt(id) >> 56n === 3n
    const door = worldActor && state.rebornDoors?.active ? rebornDoorEnemySource(tables, state, enemy.object_id) : null
    if (door)
        ensure(
            door.door.packIds[enemy.slot] === enemy.pack_id,
            'Catch target changed within the active portal',
            ErrorCode.InvalidTarget,
        )
    const difficulty = door?.worldLevel ?? selectedWorldDifficulty(tables, state)
    const useBand = !customized && worldActor && (door ? bands?.door : bands?.world) === true
    const map = door && useBand ? door.portal.row.cityId : state.world.map_id
    const row = worldDifficultyCatalogue(tables).maps.get(map)?.get(difficulty)
    let wildBuilder = !customized && row ? acquisition.wildBuilders[row.difficultLv - 1] : undefined
    let band
    // LOCAL level bands. Only current overworld spawns and authenticated
    // portal occupants qualify. Never use an unverified client-supplied level.
    if (useBand && row) {
        const monster = tables.find('enemy', enemy.config_id)
        band = worldEnemyBand(tables, monster?.enemyType, enemy.level)
        wildBuilder = door ? band?.holeStarlinkDna : band?.worldStarlinkDna
        ensure(
            Number.isSafeInteger(wildBuilder) && wildBuilder > 0,
            'Missing wild birth level rule',
            ErrorCode.GeneConfIsNull,
        )
    }
    const ruleId =
        wildBuilder ||
        customized?.builderRule ||
        Number(tables.get('game').find((r) => r.title === 'PET_WILD_DNA_POOL')?.value)
    const rule = tables.find('pet_builder_rule', ruleId)
    ensure(rule, 'Wild birth gene builder is unavailable', ErrorCode.GeneConfIsNull)
    return {
        ruleId,
        wildBuilder,
        poolIds: birthGenePoolIds(row?.dnaPoolList || rule.petDnaPoolId),
        source: {
            difficulty,
            ...(door ? { door_map_id: door.portal.row.cityId } : {}),
            ...(band ? { band_id: band.id, enemy_level: enemy.level } : {}),
        },
    }
}
