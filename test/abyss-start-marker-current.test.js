import test from 'node:test'
import assert from 'node:assert/strict'
import { abyssFixture } from './abyss-fixture.js'
import { abyssBattlePlan } from '../src/abyss-battle-config.js'
import { ErrorCode } from '../src/error-codes.js'
import { abyssStartMarkerInteraction } from '../src/abyss-start-marker.js'
import { worldInteractionRange } from '../src/world-interaction-range.js'
import { abyssRunTime, abyssTimeoutDue } from '../src/abyss-battle.js'

function fixture(name, now = 1800000000) {
    const f = abyssFixture(name)
    f.time.now = now
    const entryPackets = f.call('AbyssChallenge', f.request())
    f.call('MultiCampaignPlayerLoaded')
    f.call('StartDungeonClientOk')
    const run = f.state().abyssRun,
        plan = abyssBattlePlan(f.tables, run.dungeon_id),
        row = f.tables.find('worldmap_' + run.map_id, plan.marker),
        spawner = f.tables.find('world_spawner', row.spawnerId),
        action = String(row.interactOptions || spawner.interactOps)
            .split('|')
            .map(Number)
            .map((id) => f.tables.find('world_interact', id))
            .find((value) => value.interactAction === 10019),
        xyz = row.position.split('|').map((value) => Math.round(Number(value) * 100)),
        pos = { x: xyz[0], y: xyz[1], z: xyz[2] },
        rewardPos = { ...pos, y: pos.y + f.tables.find('world_item', spawner.resourceId).rewardHeight * 100 },
        request = {
            objs: [
                {
                    obj: { obj_id: row.id, complete: true, state_data: {}, pos: rewardPos },
                    pos: rewardPos,
                    interact_id: action.id,
                    interact_type: 0,
                    tool_type: 0,
                    tool_cfg_id: 0,
                    element_id: 0,
                    drop_type: 0,
                },
            ],
        }
    assert.equal(run.phase, 'ready', '9596 and9509 confirm loading without starting combat')
    // Simulate reaching the configured marker after loading, rather than
    // assuming that every admitted room's birth point is within interaction range.
    f.store.transact(f.session.id, 0, (state) => {
        state.world.pos = { ...pos }
    })
    return { ...f, plan, row, pos, request, entryPackets }
}
const mapUpdates = (f, packets) =>
    packets
        .filter((packet) => packet.id === f.p.byName.get('CSProtoWorldMapSync').id)
        .map((packet) => f.p.decode(f.p.byName.get('CSProtoWorldMapSync').rsp, packet.payload))
const appearances = (f, packets) =>
    packets
        .filter((packet) => packet.id === f.p.byName.get('SCProtoObjAppearNtf').id)
        .map((packet) => f.p.decode(f.p.byName.get('SCProtoObjAppearNtf').rsp, packet.payload))

test('current9133 SetComplete marker starts the admitted first wave and duplicates preserve damaged HP and the start time', () => {
    const f = fixture('abyss-marker-current')
    try {
        const before = f.state(),
            packets = f.call('WorldObjInteract', f.request),
            after = f.state(),
            run = after.abyssRun,
            update = mapUpdates(f, packets).find((value) => value.cmd === 42)
        assert.equal(run.phase, 'running')
        const initialClock = f.decode(f.entryPackets, 'SCProtoPausableClockSync'),
            clock = f.decode(packets, 'SCProtoPausableClockSync'),
            clockIndex = packets.findIndex((packet) => packet.id === 9205),
            mapIndex = packets.findIndex((packet) => packet.id === 9103)
        assert.equal(initialClock.name, 'campaign')
        assert.equal(initialClock.now_ms, '0')
        assert.equal(initialClock.paused, true)
        assert.equal(clock.name, 'campaign')
        assert.equal(clock.now_ms, '0')
        assert.equal(clock.paused, false)
        assert(
            clockIndex >= 0 && clockIndex < mapIndex,
            'clock must be installed before marker completion starts the client timer',
        )
        const info = f.decode(packets, 'SCProtoAbyssDungeonInfoSync')
        assert.deepEqual(
            info.task_tags_list.map((tag) => tag.tag_type),
            [0, 1, 2],
        )
        assert(info.task_tags_list.every((tag) => tag.status === 1))
        assert.equal(run.real_start_time, f.time.now)
        assert.deepEqual(run.wave_objects, f.plan.waves[0].objects)
        assert(update)
        assert.deepEqual(appearances(f, f.entryPackets), [], 'ready groups must not be admitted for creation')
        const appeared = appearances(f, packets)
        assert.deepEqual([...new Set(appeared.map((value) => value.obj.obj_id))], run.wave_objects)
        for (const appearance of appeared) {
            const index = packets.findIndex(
                    (packet) =>
                        packet.id === f.p.byName.get('SCProtoObjAppearNtf').id &&
                        f.p.decode(f.p.byName.get('SCProtoObjAppearNtf').rsp, packet.payload).agent_uid ===
                            appearance.agent_uid,
                ),
                controlIndex = packets.findIndex(
                    (packet) =>
                        packet.id === f.p.byName.get('SCProtoControlChangeByAddNtf').id &&
                        f.p.decode(f.p.byName.get('SCProtoControlChangeByAddNtf').rsp, packet.payload).agent_uid ===
                            appearance.agent_uid,
                )
            assert.equal(appearance.agent_type, 4)
            assert.equal(appearance.obj.obj_type, 3)
            const data = appearance.obj.obj_data[0],
                unit = BigInt(data?.cli_battle_data?.unit_id ?? 0),
                // Current SceneService.GetObjIndex reads the actor GUID, not
                // merely ObjAppearIndexData.obj_index. Missing data gives -1.
                slot =
                    unit && Number(unit & 0xffffffffn) === appearance.obj.obj_id && unit >> 56n === 3n
                        ? Number((unit >> 32n) & 0xffffffn)
                        : -1,
                actor = after.combat.entities[appearance.agent_uid]
            assert(slot >= 0, 'the native consumer must resolve a real enemy index instead of -1')
            assert.equal(data.obj_index, slot)
            assert.equal(appearance.obj.obj_index, slot)
            assert.deepEqual(appearance.obj.cli_battle_data, data.cli_battle_data)
            assert.equal(data.cli_battle_data.unit_id, appearance.agent_uid)
            assert.equal(data.cli_battle_data.fobj_base_data.hp, actor.hp)
            assert.equal(data.cli_battle_data.mon_base_data.enemy_pack, actor.pack_id)
            assert(
                mapIndex < index && index < controlIndex,
                'object data precedes creation admission, then AI ownership',
            )
            assert.equal(
                appearance.obj.obj_data.length,
                1,
                'each appearance identifies exactly one real configured slot',
            )
        }
        assert.deepEqual(
            appeared.map((value) => value.agent_uid).sort(),
            Object.values(after.combat.entities)
                .filter((e) => run.wave_objects.includes(e.object_id) && e.hp > 0)
                .map((e) => e.uuid)
                .sort(),
        )
        assert.equal(update.cmd, 42, 'first activation must clear the current client entity/world cache')
        const alive = packets.map((packet, index) => ({ packet, index })).filter(({ packet }) => packet.id === 10009)
        for (const enemy of Object.values(after.combat.entities).filter((enemy) =>
            run.wave_objects.includes(enemy.object_id),
        ))
            assert(
                alive.some(
                    ({ packet, index }) =>
                        index > mapIndex &&
                        f.p
                            .decode(f.p.byId.get(10009).rsp, packet.payload)
                            .infos.some((value) => value.uuid === enemy.uuid && value.hp === enemy.hp),
                ),
            )
        for (const id of f.plan.object_ids) {
            const object = update.map_info.objs.find((value) => value.obj_id === id)
            assert.equal(object.active, run.wave_objects.includes(id))
            assert(object.expand_data.battle_group.monsters.length > 0)
        }
        const marker = f
            .decode(packets, 'CSProtoWorldObjInteract')
            .objs.find((value) => value.obj.obj_id === f.row.id).obj
        assert.equal(marker.complete, true)
        assert.equal(marker.active, false)
        assert.equal(marker.state_data.complete, true)
        assert(packets.some((packet) => packet.id === f.p.byName.get('SCProtoAbyssDungeonInfoSync').id))
        assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM request_log WHERE message_id=11462').get().n, 0)
        assert.deepEqual(after.player, before.player)
        assert.deepEqual(after.taskRecords, before.taskRecords)
        assert.deepEqual(after.abyss, before.abyss)
        const target = Object.values(after.combat.entities).find((enemy) => run.wave_objects.includes(enemy.object_id))
        f.time.now++
        f.call('BattleInfoReduce', {
            base_time: String(f.time.now * 1000),
            uint64_dic: [run.challenges[0].control, target.uuid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1 } }],
        })
        const damaged = f.state().combat.entities[target.uuid].hp
        assert.equal(damaged, target.hp - 1)
        f.time.now++
        const duplicate = f.call('WorldObjInteract', f.request),
            repeated = f.state()
        assert.equal(repeated.abyssRun.real_start_time, run.real_start_time)
        assert.deepEqual(repeated.abyssRun.wave_objects, run.wave_objects)
        assert.equal(repeated.combat.entities[target.uuid].hp, damaged)
        assert(!mapUpdates(f, duplicate).some((value) => value.cmd === 47))
        assert(!mapUpdates(f, duplicate).some((value) => value.cmd === 42))
        assert(!duplicate.some((packet) => packet.id === f.p.byName.get('CSProtoAbyssDungeonEndSync').id))
        assert.deepEqual(appearances(f, duplicate), [])
        const live = f.call('AbyssChallengeRealStart')
        assert.deepEqual(appearances(f, live), [], 'a duplicate live projection cannot recreate the current group')
        assert.equal(f.state().combat.entities[target.uuid].hp, damaged)
        f.store.transact(f.session.id, 0, (state) => {
            for (const group of Object.values(state.abyssRun.enemy_presence.groups)) delete group.slots
        })
        const repaired = f.call('AbyssChallengeRealStart')
        assert.equal(
            appearances(f, repaired).find((a) => a.agent_uid === target.uuid).obj.obj_data[0].cli_battle_data
                .fobj_base_data.hp,
            damaged,
        )
        assert(
            repaired.some((p) => p.id === f.p.byName.get('SCProtoObjDisappearNtf').id),
            'drain the old group-wide receipt before replacing it with indexed agents',
        )
    } finally {
        f.store.close()
    }
})

test('current ready marker with an old claimed receipt still validates fresh interaction and rolls back failed first-wave publication', () => {
    const f = fixture('abyss-marker-old-receipt-current')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            // Controlled reproduction of the observed ready+claimed marker,
            // not a fabricated battle completion or a real-account repair.
            const record = state.worldObjects[state.world.map_id + ':' + f.row.id]
            record.complete = true
            record.claims = { complete: true }
            state.world.pos = { ...f.pos, x: f.pos.x + 100000 }
        })
        const far = f.store.load(f.session.id)
        assert.throws(
            () => f.call('WorldObjInteract', f.request),
            (error) => error.code === ErrorCode.InteractDistanceTooFar,
        )
        assert.deepEqual(f.store.load(f.session.id), far)
        f.store.transact(f.session.id, 0, (state) => {
            state.world.pos = { ...f.pos }
        })
        const before = f.store.load(f.session.id),
            wrong = structuredClone(f.request)
        wrong.objs[0].interact_id = 0
        assert.throws(
            () => f.call('WorldObjInteract', wrong),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.store.load(f.session.id), before)
        const encode = f.p.encode.bind(f.p),
            schema = f.p.byName.get('CSProtoWorldMapSync').rsp
        try {
            f.p.encode = (type, value) => {
                if (type === f.p.byName.get('SCProtoObjAppearNtf').rsp) throw Error('abyss native creation codec')
                return encode(type, value)
            }
            assert.throws(() => f.call('WorldObjInteract', f.request), /abyss native creation codec/)
            assert.deepEqual(f.store.load(f.session.id), before)
        } finally {
            f.p.encode = encode
        }
        try {
            f.p.encode = (type, value) => {
                if (type === f.p.byName.get('SCProtoPausableClockSync').rsp) throw Error('abyss campaign clock codec')
                return encode(type, value)
            }
            assert.throws(() => f.call('WorldObjInteract', f.request), /abyss campaign clock codec/)
            assert.deepEqual(f.store.load(f.session.id), before)
        } finally {
            f.p.encode = encode
        }
        try {
            f.p.encode = (type, value) => {
                if (type === schema && [42, 47].includes(value.cmd)) throw Error('abyss marker first-wave codec')
                return encode(type, value)
            }
            assert.throws(() => f.call('WorldObjInteract', f.request), /abyss marker first-wave codec/)
            assert.deepEqual(f.store.load(f.session.id), before)
        } finally {
            f.p.encode = encode
        }
        const packets = f.call('WorldObjInteract', f.request),
            after = f.state()
        assert.equal(after.abyssRun.phase, 'running')
        assert(mapUpdates(f, packets).some((value) => value.cmd === 42))
        assert.deepEqual(after.worldObjects[after.world.map_id + ':' + f.row.id].claims, { complete: true })
        assert.deepEqual(after.abyss, before.state.abyss)
        assert.deepEqual(after.player, before.state.player)
    } finally {
        f.store.close()
    }
})

test('captured11073 movement before9133 starts the first wave within the LOCAL five-metre tolerance while farther positions remain rejected', () => {
    const f = fixture('abyss-marker-captured-movement', 1796059513)
    try {
        assert.equal(worldInteractionRange(1000), 1500, 'the user-selected LOCAL tolerance is fixed at five metres')
        // From20261130031238.jsonl lines79/82/84. Only the control GUID is
        // remapped to this isolated account; coordinates, timestamps and order
        // are retained. The caller never writes the player onto the marker.
        assert.deepEqual(f.pos, { x: 12655, y: 23043, z: 18174 })
        const control = f.state().abyssRun.challenges[0].control,
            move = (pos, timestamp, velocity) =>
                f.call('StateUpdate', {
                    move_msg: {
                        map_id: f.state().world.map_id,
                        move: [
                            {
                                uuid: control,
                                info: {
                                    pos,
                                    timestamp,
                                    is_ground: 1,
                                    angle: 66,
                                    area_id: 0,
                                    ...(velocity ? { velocity } : {}),
                                },
                            },
                        ],
                    },
                })
        move({ x: 11307, y: 23045, z: 17516 }, '1796059513556')
        f.time.now = 1796059514
        const last = { x: 11618, y: 23045, z: 17650 }
        move(last, '1796059514560', { x: 390, y: 0, z: 173 })
        assert.deepEqual(f.state().world.pos, last)
        const distance = Math.hypot(...['x', 'y', 'z'].map((axis) => last[axis] - f.pos[axis]))
        assert(distance > 1100 && distance < 1200, 'actual sample is outside the original10m+1m limit')
        const before = f.state(),
            context = { tables: f.tables, state: before, now: f.time.now, combatSessionId: f.session.token },
            spawner = f.tables.find('world_spawner', f.row.spawnerId)
        const far = structuredClone(before)
        far.world.pos = { ...f.pos, x: f.pos.x + 1501 }
        assert.throws(
            () => abyssStartMarkerInteraction({ ...context, state: far }, f.row, spawner, f.request.objs[0]),
            (error) => error.code === ErrorCode.InteractDistanceTooFar,
        )
        far.world.pos.x--
        assert(abyssStartMarkerInteraction({ ...context, state: far }, f.row, spawner, f.request.objs[0]))
        assert.deepEqual(f.state(), before)
        const packets = f.call('WorldObjInteract', f.request),
            after = f.state()
        assert.equal(after.abyssRun.phase, 'running')
        assert.deepEqual(after.abyssRun.wave_objects, f.plan.waves[0].objects)
        assert(mapUpdates(f, packets).some((value) => value.cmd === 42))
        assert.deepEqual(after.world.pos, last, 'reward/object coordinates cannot become the player position')
        assert.deepEqual(after.player, before.player)
        assert.deepEqual(after.abyss, before.abyss)
    } finally {
        f.store.close()
    }
})

test('current abyss partial defeat updates the live roster without revoking survivor control on refresh', (t) => {
    const f = fixture('abyss-partial-current')
    t.after(() => f.store.close())
    f.call('WorldObjInteract', f.request)
    const run = f.state().abyssRun,
        id = run.wave_objects[0],
        initial = run.scene_objects.find((o) => o.obj_id === id).expand_data.battle_group,
        target = initial.monsters[1],
        hit = {
            base_time: String(++f.time.now * 1000),
            uint64_dic: [run.challenges[0].control, target.uid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -target.hp } }],
        }
    const died = f.call('BattleInfoReduce', hit),
        updates = mapUpdates(f, died)
    assert.deepEqual(
        updates.map((o) => o.cmd),
        [4],
    )
    assert.deepEqual(
        updates[0].map_info.objs.map((o) => o.obj_id),
        [id],
    )
    const delta = updates[0].map_info.objs[0].expand_data.battle_group
    assert.deepEqual(delta.world_indexes, [0, 2, 3])
    assert.equal(delta.monsters[1].id, target.id)
    assert(!delta.monsters[0].id)
    const state = f.state(),
        stored = state.worldObjects[run.map_id + ':' + id].expand_data.battle_group
    assert.equal(stored.monsters[1].hp, 0)
    assert.deepEqual(stored.world_indexes, delta.world_indexes)
    assert.deepEqual(state.abyssRun.scene_objects.find((o) => o.obj_id === id).expand_data.battle_group, stored)
    assert.deepEqual(mapUpdates(f, f.call('BattleInfoReduce', hit)), [])
    const live = f.call('AbyssChallengeRealStart')
    assert.deepEqual(appearances(f, live), [])
    const removed = f.p.byName.get('SCProtoObjDisappearNtf')
    assert.deepEqual(
        live.filter((p) => p.id === removed.id).map((p) => f.p.decode(removed.rsp, p.payload).agent_uid),
        [target.uid],
    )
    assert(![...died, ...live].some((p) => p.id === f.p.byName.get('SCProtoControlChangeByDelNtf').id))
    assert.deepEqual(
        f.state().abyssRun.enemy_presence.groups[id].slots,
        [0, 2, 3].map((i) => initial.monsters[i].uid),
    )
})

test('current abyss wave completion releases old creation agents and admits only the next actual group', () => {
    const f = fixture('abyss-native-wave-registration-current')
    try {
        const first = f.call('WorldObjInteract', f.request),
            firstAppearance = appearances(f, first)[0],
            before = f.state(),
            enemies = Object.values(before.combat.entities).filter((enemy) =>
                before.abyssRun.wave_objects.includes(enemy.object_id),
            )
        // LocalMap excludes mode16's type50 group from automatic creation.
        // A current ServerMap creation record, not merely active/HP, is required.
        const activeObjects = new Set(
                mapUpdates(f, first)
                    .flatMap((value) => value.map_info.objs ?? [])
                    .filter((value) => value.active)
                    .map((value) => value.obj_id),
            ),
            creationRecords = new Set(appearances(f, first).map((value) => value.obj.obj_id))
        assert(activeObjects.has(f.plan.waves[0].objects[0]))
        assert(
            creationRecords.has(f.plan.waves[0].objects[0]),
            'active objects cannot substitute for AddCreateObject admission',
        )
        let packets
        for (const enemy of enemies) {
            f.time.now++
            packets = f.call('BattleInfoReduce', {
                base_time: String(f.time.now * 1000),
                uint64_dic: [before.abyssRun.challenges[0].control, enemy.uuid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -enemy.hp } }],
            })
        }
        const hp = packets
            .filter((p) => p.id === 10009)
            .flatMap((p) => f.p.decode(f.p.byId.get(10009).rsp, p.payload).infos)
        const newActors = appearances(f, packets).map((a) => a.agent_uid)
        assert.deepEqual(
            hp
                .filter((x) => x.hp > 0)
                .map((x) => x.uuid)
                .sort(),
            newActors.sort(),
        )
        assert(
            hp.some((x) => x.hp === 0 && x.uuid === enemies.at(-1).uuid),
            'preserve final hit before wave change',
        )
        const disappeared = packets
            .filter((packet) => packet.id === f.p.byName.get('SCProtoObjDisappearNtf').id)
            .map((packet) => f.p.decode(f.p.byName.get('SCProtoObjDisappearNtf').rsp, packet.payload))
        assert(disappeared.some((value) => value.agent_uid === firstAppearance.agent_uid))
        assert.deepEqual(
            [...new Set(appearances(f, packets).map((value) => value.obj.obj_id))],
            f.plan.waves[1].objects,
        )
        assert.deepEqual(Object.keys(f.state().abyssRun.enemy_presence.groups).map(Number), f.plan.waves[1].objects)
        assert.equal(f.state().abyssRun.phase, 'running')
        assert.equal(f.state().abyss.modes[1].levels[10001].passed, false)
    } finally {
        f.store.close()
    }
})

test('current abyss campaign clock pauses server timeout and challenge elapsed time, resumes and restores after graph-ready without resetting combat', () => {
    const f = fixture('abyss-campaign-clock-current')
    try {
        f.call('WorldObjInteract', f.request)
        const start = f.time.now,
            snapshot = (packets) => f.decode(packets, 'SCProtoPausableClockSync')
        f.time.now += 5
        const paused = snapshot(f.call('GamePause', { operate: true, game_time: String(f.time.now * 1000) }))
        assert.equal(paused.now_ms, '5000')
        assert.equal(paused.paused, true)
        const pauseDuration = f.plan.limit + 1
        f.time.now += pauseDuration
        assert.equal(abyssRunTime(f.state().abyssRun, f.time.now), 5)
        assert.equal(abyssTimeoutDue(f.tables, f.state(), f.time.now), false)
        const stale = snapshot(f.call('GamePause', { operate: false, game_time: String(start * 1000) }))
        assert.equal(stale.paused, true)
        assert.equal(stale.now_ms, '5000')
        const resumed = snapshot(f.call('GamePause', { operate: false, game_time: String(f.time.now * 1000) }))
        assert.equal(resumed.paused, false)
        assert.equal(resumed.now_ms, '5000')
        assert.equal(resumed.total_paused_ms, String(pauseDuration * 1000))
        f.time.now += 116
        const live = f.call('AbyssChallengeRealStart'),
            tags = f.decode(live, 'SCProtoAbyssDungeonInfoSync').task_tags_list,
            liveClock = snapshot(live),
            before = f.state()
        assert.equal(liveClock.now_ms, '121000')
        assert.deepEqual(
            tags.map((tag) => tag.status),
            [1, 1, 3],
        )
        assert(mapUpdates(f, live).some((value) => value.cmd === 47))
        assert(!mapUpdates(f, live).some((value) => value.cmd === 42), 'live refresh must not rebuild the same wave')
        assert.equal(snapshot(f.call('StartDungeonClientOk')).now_ms, '121000')
        assert.deepEqual(f.state().combat.entities, before.combat.entities)
        const dead = Object.values(before.combat.entities).find((e) =>
            before.abyssRun.wave_objects.includes(e.object_id),
        )
        f.call('BattleInfoReduce', {
            base_time: String(f.time.now * 1000),
            uint64_dic: [before.abyssRun.challenges[0].control, dead.uuid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -dead.hp } }],
        })
        const cold = {},
            entry = f.p.byName.get('CSProtoEnterGame'),
            coldPackets = f.game.dispatch(cold, {
                id: entry.id,
                seq: 9001,
                payload: f.p.encode(entry.req, { open_id: 'abyss-campaign-clock-current' }),
            })
        assert.equal(snapshot(coldPackets).now_ms, '0')
        assert.equal(snapshot(coldPackets).paused, true)
        assert.deepEqual(appearances(f, coldPackets), [], 'cold login must wait for the destination graph')
        const loaded = f.p.byName.get('CSProtoMultiCampaignPlayerLoaded'),
            loadedPackets = f.game.dispatch(cold, { id: loaded.id, seq: 9002, payload: f.p.encode(loaded.req, {}) })
        assert.deepEqual(appearances(f, loadedPackets), [], 'full map sync alone must not race the graph')
        const ready = f.p.byName.get('CSProtoStartDungeonClientOk'),
            readyPackets = f.game.dispatch(cold, { id: ready.id, seq: 9003, payload: f.p.encode(ready.req, {}) })
        assert.equal(snapshot(readyPackets).now_ms, '121000')
        const batches = readyPackets.filter((p) => p.id === 10009)
        assert.equal(batches.length, 1)
        assert(readyPackets.indexOf(batches[0]) < readyPackets.findIndex((p) => p.id === 11063))
        const infos = f.p.decode(f.p.byId.get(10009).rsp, batches[0].payload).infos
        assert.deepEqual(
            infos.map((x) => x.uuid).sort(),
            appearances(f, readyPackets)
                .map((a) => a.agent_uid)
                .sort(),
        )
        assert(
            infos.every(
                (x) => x.hp === before.combat.entities[x.uuid].hp && x.reason === 0 && x.final_blow_guid === '0',
            ),
        )
        assert.deepEqual(
            [...new Set(appearances(f, readyPackets).map((value) => value.obj.obj_id))],
            f.plan.waves[0].objects,
        )
        assert(
            !appearances(f, readyPackets).some((a) => a.agent_uid === dead.uuid),
            'cold reconstruction cannot admit a dead slot',
        )
        assert.equal(f.state().combat.entities[dead.uuid].hp, 0)
        assert.equal(f.state().abyssRun.real_start_time, start + pauseDuration)
        const retryPackets = f.call('AbyssChallengeRetry'),
            retry = snapshot(retryPackets)
        assert.equal(retry.now_ms, '0')
        assert.equal(retry.paused, true)
        assert.equal(retry.total_paused_ms, '0')
        assert.deepEqual(appearances(f, retryPackets), [])
    } finally {
        f.store.close()
    }
})
