import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { TaskGraphs } from './tasks.js'
import { taskOverrideNodeIds } from './task-action-data.js'
import { pairs } from './battle.js'
import { immutableObservation } from './immutable-observation.js'
import { readDraftField } from './dirty-rows.js'

const graphs = new WeakMap(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
export function playerTransformMode(tables, state, configId, { strict = true } = {}) {
    let cache = graphs.get(tables)
    if (!cache) graphs.set(tables, (cache = { reader: new TaskGraphs(tables), observe: immutableObservation() }))
    const tasks = readDraftField(state, 'tasks'),
        epochs = readDraftField(state, 'taskEpochs'),
        map = state.world.map_id
    // Movement and every hit in a report consult the same controller. Mutable
    // drafts must still see node edits and new attempts in the same request.
    return cache.observe(tasks, [tasks, epochs, map, configId, strict], () =>
        transformMode(cache.reader, tasks, epochs, map, configId, strict),
    )
}

function transformMode(reader, tasks, epochs, map, configId, strict) {
    const active = []
    for (const task of tasks ?? []) {
        reader.get(task.task_id).controllers.forEach((controller, index) => {
            const data = controller.__type_TaskKiboTransferDataController
            if (!data) return
            if (!controller.isAllTask && !task.nodes.some((n) => n.node_id === controller.nodeId)) {
                const overrides = taskOverrideNodeIds(controller)
                if (!task.nodes.some((n) => overrides.includes(n.node_id))) return
            }
            ensure(
                uint(data.monsterId) && data.monsterId > 0 && typeof data.useServerHpLogic === 'boolean',
                'Active task transform controller is malformed',
                ErrorCode.GameConfig,
            )
            const epoch = epochs?.[task.task_id] ?? 1
            ensure(uint(epoch) && epoch > 0, 'Task transform attempt is malformed', ErrorCode.GameConfig)
            active.push({
                task_id: task.task_id,
                task_epoch: epoch,
                controller_index: index,
                monster_id: data.monsterId,
                use_server_hp: data.useServerHpLogic,
            })
        })
    }
    const matching = active.filter((r) => r.monster_id === configId)
    ensure(matching.length <= 1, 'Task transform source is ambiguous', ErrorCode.GameConfig)
    ensure(
        !strict || !active.some((r) => r.use_server_hp && r.monster_id !== configId),
        'Transform does not match the active task controller',
        ErrorCode.InvalidLogic,
    )
    const source = matching[0]
    // Current world-playable, bowling and blueprint callers pass false. The
    // only current server-HP producer is the active typed task controller.
    return source?.use_server_hp
        ? Object.freeze({
              use_server_hp: true,
              source: Object.freeze(source),
              key: 'task:' + map + ':' + JSON.stringify(source),
          })
        : Object.freeze({ use_server_hp: false, source: null, key: 'local:' + map })
}

export function playerTransformMaxHp(tables, configId, level) {
    const enemy = tables.find('enemy', configId),
        unit = enemy && tables.find('unit', enemy.unitId),
        property = enemy && tables.find('unit_property', enemy.propertyId),
        // Current0600e221 falls back to an enemy_pack keyed by configID even
        // though CreateControllableData.enemyPackId is zero for this caller.
        pack = tables.find('enemy_pack', configId),
        type = pack ? pack.templateID : enemy?.enemyType
    ensure(
        enemy && unit && property && uint(type) && uint(level) && level > 0,
        'Transform property source is unavailable',
        ErrorCode.GameConfig,
    )
    const base = tables.find('template_value', property.baseAttributeId),
        growth = tables.find('template_value', (3000 + type) * 1000 + level)
    ensure(base && growth, 'Transform HP templates are unavailable', ErrorCode.GameConfig)
    const first = pairs(base.baseAttribute).get(5),
        second = pairs(growth.baseAttribute).get(5),
        value = Math.fround(Math.fround(Math.fround(first) * Math.fround(second)) / 10000),
        hp = Math.floor(value)
    ensure(
        Number.isSafeInteger(hp) && hp > 0 && hp <= 0x7fffffff,
        'Transform HP template result is invalid',
        ErrorCode.GameConfig,
    )
    //0600dfd8 injects no attributes and difficulty=0; do not inherit hero
    // equipment/HP or apply world/dungeon enemy participant multipliers.
    return hp
}

export function currentServerTransform(tables, state, id) {
    const transform = state.world.transform
    if (
        !transform ||
        transform.guid !== String(id) ||
        transform.map_id !== state.world.map_id ||
        transform.use_server_hp !== true
    )
        return null
    ensure(
        transform.vitals_version === 1 &&
            uint(transform.max_hp) &&
            transform.max_hp > 0 &&
            uint(transform.hp) &&
            transform.hp <= transform.max_hp,
        'Saved transform vitals are malformed',
        ErrorCode.GameConfig,
    )
    const mode = playerTransformMode(tables, state, transform.config_id, { strict: false })
    return mode.use_server_hp && mode.key === transform.mode_key ? transform : null
}
// Kind17 GUIDs, as canonical decimal text of equal width.
const firstTransform = (17n << 56n).toString(),
    afterTransform = (18n << 56n).toString()
function ownTransformNamespace(state, id) {
    const text = String(id ?? '0')
    if (text[0] !== '0' && (text.length !== 19 || text < firstTransform || text >= afterTransform)) return false
    const owner = state.player.basic_info.id
    if (!/^\d{1,20}$/.test(text) || !uint(owner) || owner === 0) return false
    const n = BigInt(text),
        index = Number((n >> 32n) & 0xffffffn)
    return n >> 56n === 17n && (n & 0xffffffffn) === BigInt(owner) && index > 0x400000 && index < 0x800000
}
export function currentPlayerTransform(tables, state) {
    const transform = state.world.transform
    if (!transform || transform.map_id !== state.world.map_id || !ownTransformNamespace(state, transform.guid))
        return null
    if (transform.use_server_hp === true) return currentServerTransform(tables, state, transform.guid)
    return transform.use_server_hp === false && transform.mode_key === 'local:' + state.world.map_id ? transform : null
}
export function inactivePlayerTransform(tables, state, id) {
    // Namespace recognition only suppresses stale input; it grants no actor
    // authority. Every applied HP update requires the exact active receipt.
    if (!ownTransformNamespace(state, id)) return false
    const transform = state.world.transform
    return (
        !transform ||
        transform.guid !== String(id) ||
        transform.map_id !== state.world.map_id ||
        (transform.use_server_hp === true && !currentServerTransform(tables, state, id))
    )
}
export function changePlayerTransformHp(tables, state, battle, id, delta, now) {
    const transform = currentServerTransform(tables, state, id)
    if (!transform || delta === undefined) return null
    ensure(Number.isSafeInteger(delta), 'Invalid transform HP change', ErrorCode.InvalidArgument)
    const hp = transform.hp === 0 ? 0 : Math.max(0, Math.min(transform.max_hp, transform.hp + delta)),
        old = battle.entities[id] ?? {},
        value = {
            ...old,
            uuid: id,
            owner_id: transform.owner_id,
            transformed: true,
            max_hp: transform.max_hp,
            hp,
            sp: old.sp ?? 0,
            alive_state: hp > 0 ? 0 : 1,
            updated_at: now,
        }
    //10705 uses a shallow combat draft. Replace the entire world path so an
    // encoder failure cannot mutate the base or an earlier deferred profile.
    state.world = { ...state.world, transform: { ...transform, hp } }
    battle.entities[id] = value
    return { uuid: id, hp, sp: value.sp, alive_state: value.alive_state, reason: 0 }
}
