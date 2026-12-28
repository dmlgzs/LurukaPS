import source from '../configs/playable-transfer-points.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { observeArtifactSource } from './source-diagnostics.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

// A blueprint return does not unlock a public waypoint or complete a playable.
// The server cannot attest which local graph node fired; this is a bounded
// LOCAL return permission for a running playable, not a completion witness.
export function currentPlayableTransferPoint(tables, state, point, request) {
    if (!point || point.cityId !== state.world.map_id || request.is_stuck === true) return null
    ensure(
        observeArtifactSource('playable-transfer-points', source) &&
            source.format === 1 &&
            Array.isArray(source.profiles),
        'Playable transfer source is malformed',
        ErrorCode.GameConfig,
    )
    for (const profile of source.profiles) {
        const run = state.playableRuns?.[profile.playId]
        if (!run || run.map_id !== point.cityId) continue
        // Current restartable playable objects also remain after completion
        // (06008abd/06008ac5). Their return triggers do not award another clear.
        const finish = state.playableFinishes?.[profile.playId],
            completed =
                run.status === 3 &&
                tables.find('playable', profile.playId)?.canRestart === 1 &&
                finish?.play_id === profile.playId &&
                finish.map_id === run.map_id &&
                Number.isSafeInteger(finish.finished_at) &&
                finish.finished_at >= run.time
        if (![1, 2].includes(run.status) && !completed) continue
        ensure(
            positive(profile.playId) &&
                positive(profile.blueprintId) &&
                Array.isArray(profile.transfers) &&
                /^[a-f0-9]{64}$/.test(profile.playableSourceSha256) &&
                /^[a-f0-9]{64}$/.test(profile.graphSha256) &&
                run.play_id === profile.playId &&
                Number.isSafeInteger(run.time) &&
                run.time > 0,
            'Running playable transfer source is malformed',
            ErrorCode.GameConfig,
        )
        const transfer = profile.transfers.find(
            (r) =>
                r.pointId === point.id &&
                r.mapId === point.cityId &&
                r.keepPlayable === (request.is_keep_playable ?? false) &&
                r.showType === (request.client_trans_data ?? 0),
        )
        if (!transfer) continue
        ensure(
            Array.isArray(transfer.placements) &&
                transfer.placements.every((r) => positive(r.mapId) && positive(r.objectId) && positive(r.spawnerId)),
            'Playable transfer placement source is malformed',
            ErrorCode.GameConfig,
        )
        ensure(
            tables.find('playable', profile.playId) &&
                tables.find('world_blueprint', profile.blueprintId)?.path === profile.blueprintPath,
            'Playable transfer configuration is unavailable',
            ErrorCode.GameConfig,
        )
        ensure(
            transfer.placements.some((binding) => {
                const row = tables.find('worldmap_' + binding.mapId, binding.objectId)
                return (
                    binding.mapId === point.cityId &&
                    row?.cityId === point.cityId &&
                    row.expandId === profile.playId &&
                    row.spawnerId === binding.spawnerId &&
                    tables.find('world_spawner', row.spawnerId)?.objectType === 101
                )
            }),
            'Playable transfer placement is unavailable',
            ErrorCode.GameConfig,
        )
        return point
    }
    return null
}
