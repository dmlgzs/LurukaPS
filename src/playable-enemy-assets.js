import { createHash } from 'node:crypto'
import source from '../configs/playable-enemies.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { observeArtifactSource } from './source-diagnostics.js'
import { tableExportManifest } from './table-source.js'

const exported = new Map(source.playables.map((asset) => [asset.id, asset])),
    catalogues = new WeakMap()
ensure(
    observeArtifactSource('playable-enemy-assets', source),
    'Playable enemy source metadata is malformed',
    ErrorCode.GameConfig,
)

// Tables with display_slots carry every playable's enemy groups. Older tables
// kept them in the playable assets, which the config was exported from.
function tableAssets(tables) {
    const shown = new Map(
            tables
                .get('display_slots')
                .filter((row) => row.id.startsWith('playable_'))
                .map((row) => [row.id, row.posList.split('|').length]),
        ),
        objects = Map.groupBy(tables.get('playable_object'), (row) => row.playableId),
        assets = new Map()
    for (const { id } of tables.get('playable')) {
        const groups = (objects.get(id) ?? [])
            .filter((row) => row.expandId > 0 && tables.find('world_spawner', row.spawnerId)?.objectType === 50)
            .map((row) => ({
                index: row.objectId,
                enemy_group: row.expandId,
                enemies: String(tables.find('world_enemy_group', row.expandId)?.enemyList ?? '')
                    .split('|')
                    .filter(Boolean)
                    .map(Number)
                    .slice(0, shown.get(`playable_${id}_${row.objectId}`)),
            }))
        // An unchanged playable keeps the identity its saved enemies refer to.
        const known = exported.get(id),
            text = signature(groups)
        assets.set(
            id,
            known && signature(known.groups) === text
                ? known
                : { id, groups, fingerprint: createHash('sha256').update(text).digest('hex') },
        )
    }
    return assets
}
const signature = (groups) =>
    JSON.stringify(
        groups
            .map(({ index, enemy_group, enemies }) => [index, enemy_group, enemies])
            .sort(([left], [right]) => left - right),
    )

export function playableEnemyAsset(tables, id) {
    let assets = catalogues.get(tables)
    if (!assets) {
        assets = tableExportManifest(tables)?.names.has('display_slots') ? tableAssets(tables) : exported
        catalogues.set(tables, assets)
    }
    return assets.get(id)
}
