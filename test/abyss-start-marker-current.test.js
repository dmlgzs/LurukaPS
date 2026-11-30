import test from 'node:test'
import assert from 'node:assert/strict'
import { abyssFixture } from './abyss-fixture.js'
import { abyssBattlePlan } from '../src/abyss-battle-config.js'
import { ErrorCode } from '../src/error-codes.js'

function fixture(name) {
    const f = abyssFixture(name)
    f.call('AbyssChallenge', f.request())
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
    return { ...f, plan, row, pos, request }
}
const mapUpdates = (f, packets) =>
    packets
        .filter((packet) => packet.id === f.p.byName.get('CSProtoWorldMapSync').id)
        .map((packet) => f.p.decode(f.p.byName.get('CSProtoWorldMapSync').rsp, packet.payload))

test('current9133 SetComplete marker starts the admitted first wave and duplicates preserve damaged HP and the start time', () => {
    const f = fixture('abyss-marker-current')
    try {
        const before = f.state(),
            packets = f.call('WorldObjInteract', f.request),
            after = f.state(),
            run = after.abyssRun,
            update = mapUpdates(f, packets).find((value) => value.cmd === 47)
        assert.equal(run.phase, 'running')
        assert.equal(run.real_start_time, f.time.now)
        assert.deepEqual(run.wave_objects, f.plan.waves[0].objects)
        assert(update)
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
        assert(!duplicate.some((packet) => packet.id === f.p.byName.get('CSProtoAbyssDungeonEndSync').id))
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
                if (type === schema && value.cmd === 47) throw Error('abyss marker first-wave codec')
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
        assert(mapUpdates(f, packets).some((value) => value.cmd === 47))
        assert.deepEqual(after.worldObjects[after.world.map_id + ':' + f.row.id].claims, { complete: true })
        assert.deepEqual(after.abyss, before.state.abyss)
        assert.deepEqual(after.player, before.state.player)
    } finally {
        f.store.close()
    }
})
