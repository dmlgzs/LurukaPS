import { ErrorCode } from '../error-codes.js'
import { worldElevatorFloors } from '../world-elevators.js'
import { worldView, editWorld, putWorld } from '../world-object-draft.js'
import fs from 'node:fs'
import { ensure } from './common.js'
import { WorldObjectCatalog } from '../world-objects.js'
import { worldVirtualStateRule, validVirtualStateCode } from '../world-virtual-state.js'
const configured = JSON.parse(
    fs.readFileSync(new URL('../../configs/world-elevator-rules.json', import.meta.url), 'utf8'),
)
const blueprints = new Map(configured.blueprints.map((rule) => [rule.path, rule.target_steps]))
const catalogs = new WeakMap()
function objectCatalog(tables) {
    let catalog = catalogs.get(tables)
    if (!catalog) catalogs.set(tables, (catalog = new WorldObjectCatalog(tables)))
    return catalog
}
export function registerWorldElevator(on, tables) {
    const catalog = objectCatalog(tables)
    on('WorldMapTakeElevator', (c, r) => {
        const map = c.state.world.map_id
        const { row, spawner } = catalog.object(map, r.obj_id)
        const floors = worldElevatorFloors(row, spawner)
        const controllers = worldVirtualStateRule(tables, row, spawner)
        if (floors) {
            ensure(floors.length, 'World elevator floor configuration unavailable', ErrorCode.GameConfig)
            ensure(
                Number.isInteger(r.floor) && floors.includes(r.floor),
                'Elevator target is not configured',
                ErrorCode.InvalidArgument,
            )
            const repair = tables
                    .get('common_world_repair')
                    .find((rule) => rule.cityId === map && rule.worldmapId === r.obj_id),
                saved = worldView(c.state)?.[map + ':' + r.obj_id]
            ensure(
                !repair || saved?.complete || saved?.claims?.repair?.id === repair.id,
                'Elevator has not been repaired',
                ErrorCode.InvalidArgument,
            )
        } else if (controllers) {
            ensure(
                validVirtualStateCode(controllers, r.floor),
                'Virtual-state packed target is not configured',
                ErrorCode.InvalidArgument,
            )
        } else {
            const blueprint = tables.find('world_blueprint', row.blueprint || spawner.blueprint)
            const steps = blueprints.get(blueprint?.path)
            ensure(steps, 'World elevator or puzzle configuration unavailable', ErrorCode.GameConfig)
            ensure(Number.isInteger(r.floor) && steps.includes(r.floor), 'Elevator target is not configured')
        }
        const key = map + ':' + r.obj_id,
            old = worldView(c.state)?.[key]
        const changed = old?.state_data?.step !== r.floor || old?.active === undefined
        const record = old
            ? { ...old }
            : {
                  obj_id: r.obj_id,
                  active: true,
                  complete: !!row.initialCompleteState,
                  time: c.now,
                  next_time: 0,
              }
        if (changed) {
            // A sparse 9103 object defaults active to false in ServerMap.
            // Preserve explicitly configured visibility, repair only missing data.
            record.active ??= true
            record.state_data = { ...record.state_data, step: r.floor }
            putWorld(c.state, key, record)
        }
        const { claims, ...obj } = record
        if (changed)
            c.pushBefore('CSProtoWorldMapSync', {
                cmd: 2,
                creator_id: c.id,
                player_id: c.id,
                notify_id: c.id,
                map_id: map,
                map_info: { creator_id: c.id, map_id: map, exist: true, area_id: c.state.world.area_id, objs: [obj] },
            })
        // Blueprint callbacks and virtual-state receivers consume this exact step.
        // Do not conflate the mechanism state with chest collection/completion.
        return { obj }
    })
}

export function repairSavedElevatorVisibility(tables, state) {
    const catalog = objectCatalog(tables)
    for (const [key, record] of Object.entries(worldView(state) ?? {})) {
        if (record.active !== undefined || record.complete || record.claims?.complete) continue
        const [map, id] = key.split(':').map(Number)
        try {
            const { row, spawner } = catalog.object(map, id)
            const floors = worldElevatorFloors(row, spawner)
            if (floors) {
                if (floors.includes(record.state_data?.step)) editWorld(state, key).active = true
                continue
            }
            const controllers = worldVirtualStateRule(tables, row, spawner)
            if (controllers) {
                if (validVirtualStateCode(controllers, record.state_data?.step)) editWorld(state, key).active = true
                continue
            }
            const blueprint = tables.find('world_blueprint', row.blueprint || spawner.blueprint)
            if (blueprints.get(blueprint?.path)?.includes(record.state_data?.step)) editWorld(state, key).active = true
        } catch {
            // Other dynamic/task object records are outside this repair scope.
        }
    }
}
