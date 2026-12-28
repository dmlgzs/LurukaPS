import { beginSceneTransition } from '../src/scene-transition.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { randomMountSpeed } from '../src/mounts.js'
import { petData } from '../src/pets.js'
import { petModules } from '../src/battle.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
function fixture() {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        session = {}
    let seq = 1
    const call = (name, r = {}, who = session) => {
        const e = protocol.byName.get(`CSProto${name}`)
        return game.dispatch(who, { id: e.id, seq: seq++, payload: protocol.encode(e.req, r) }).map((packet) => ({
            id: packet.id,
            data: protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        }))
    }
    call('EnterGame', { open_id: 'mount-data' })
    // Only the three current species required by these cases; normal starts
    // without owned pets. Use the real reward/identity producer, not raw GUIDs.
    call('GMCommands', {
        cmds: [500022, 500297, 500820].map((id) => ({
            command: Buffer.from(`give 5 ${id} 1`).toString('base64'),
        })),
    })
    return { store, call, session, state: () => store.load(session.id).state, close: () => store.close() }
}

test('mount speed uses current weighted ranges and login repairs missing speed and selected ride', () => {
    const rows = tables.get('mount_speed'),
        total = rows.reduce((sum, row) => sum + row.weight, 0)
    assert.equal(
        randomMountSpeed(tables, (a, b) => (b === undefined ? 0 : a)),
        rows[0].min,
    )
    assert.equal(
        randomMountSpeed(tables, (a, b) => (b === undefined ? total - 1 : b - 1)),
        rows.at(-1).max,
    )
    const f = fixture()
    try {
        const wolf = f.state().pets.find((p) => p.config_id === 500022),
            glider = f.state().pets.find((p) => p.config_id === 500297)
        assert.equal(glider.speed, 10000)
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === wolf.guid).roulette_pos = 2
            s.pets.find((p) => p.guid === glider.guid).roulette_pos = 1
            delete s.pets.find((p) => p.guid === wolf.guid).speed
            delete s.pets.find((p) => p.guid === glider.guid).speed
            delete s.mountRideId
        })
        const second = {},
            packets = f.call('EnterGame', { open_id: 'mount-data' }, second),
            ride = packets.find((x) => x.id === 6565).data,
            petInfo = packets.find((x) => x.id === 6517).data
        assert.equal(ride.ride_id, wolf.guid)
        assert.equal(f.state().mountRideId, wolf.guid)
        const repaired = f.state().pets.find((p) => p.guid === wolf.guid).speed
        assert(rows.some((row) => repaired >= row.min && repaired <= row.max))
        assert(petInfo.pet_infos.pets.find((p) => p.guid === wolf.guid).speed > 0)
        assert.equal(petInfo.pet_infos.pets.find((p) => p.guid === glider.guid).speed, 10000)
        const state = f.state()
        const movement = (pet) =>
            petModules(tables, state, pet, []).modules.flatMap((m) =>
                m.sub_modules.flatMap((sub) =>
                    sub.attrs.attrs
                        .filter((a) => [35, 36].includes(a.attr_id))
                        .map((a) => [m.module_type, a.attr_id, Number(a.attr_val)]),
                ),
            )
        assert.deepEqual(movement(glider), [
            [6, 35, 34999],
            [6, 36, 42000],
        ])
        const nonMount = petData(tables, 500093, '1', 1, 1001, () => 0)
        assert.deepEqual(movement(nonMount), [
            [6, 35, 80000],
            [6, 36, 80000],
        ])
        // 500022 at 95% speed, then its configured 120% sprint.
        assert.deepEqual(movement({ ...wolf, speed: 9500 }), [
            [6, 35, 75999],
            [6, 36, 91200],
        ])
    } finally {
        f.close()
    }
})

test('mount roulette selection supplies short-press ride ID and mount actions ignore unfinished satiety', () => {
    const f = fixture()
    try {
        const wolf = f.state().pets.find((p) => p.config_id === 500022),
            cloud = f.state().pets.find((p) => p.config_id === 500820)
        f.call('GMCommands', {
            cmds: [wolf, cloud].map((p) => ({
                command: Buffer.from(`give 25 ${tables.find('mount', p.config_id).unlock} 1`).toString('base64'),
            })),
        })
        assert.equal(f.state().mountRideId, '0')
        const set = f.call('PetSetRoulettePos', { guid: wolf.guid, pos: 1 })
        assert.equal(set.find((x) => x.id === 6565).data.ride_id, wolf.guid)
        f.call('PetSetRoulettePos', { guid: cloud.guid, pos: 2 })
        const mounted = f.call('WorldMapPlayerStatus', { status: 1, arg: cloud.guid, doRecord: true })
        assert.equal(mounted.find((x) => x.id === 6565).data.ride_id, cloud.guid)
        assert.equal(mounted.filter((x) => x.id === 9103)[0].data.map_info.players[0].group, undefined)
        const before = f.state().pets.find((p) => p.guid === cloud.guid).satiety_val
        const action = f.call('WorldMapPlayerPlayerAction', { action: 2 })
        assert(action.some((x) => x.id === 9120))
        assert(!action.some((x) => x.id === 6517))
        assert.equal(f.state().pets.find((p) => p.guid === cloud.guid).satiety_val, before)
        const skill = f.call('WorldMapPlayerPlayerAction', { action: 3 })
        assert(skill.some((x) => x.id === 9120))
        assert(!skill.some((x) => x.id === 6517))
        assert.equal(f.state().pets.find((p) => p.guid === cloud.guid).satiety_val, before)
        f.call('WorldMapPlayerStatus', { status: 0, arg: '0', doRecord: true })
        const snapshot = f.store.load(f.session.id)
        assert(f.call('WorldMapPlayerPlayerAction', { action: 3 }).some((x) => x.id === 9120))
        assert.deepEqual(f.store.load(f.session.id), snapshot)
        const remove = f.call('PetRemoveRoulettePos', { u32: 2 })
        assert.equal(remove.find((x) => x.id === 6565).data.ride_id, wolf.guid)
    } finally {
        f.close()
    }
})

test('scene mount cleanup runs only for a real map change and preserves selected ride and unrelated player status', () => {
    const state = {
        world: { map_id: 100, status: 1, status_arg: 'mount', mount: 'mount', mount_status: 2, pendingMountExit: true },
        mountRideId: 'mount',
    }
    assert.equal(beginSceneTransition(state, 100, 1, 256), false)
    assert.equal(state.world.status, 1)
    state.world.map_id = 102 // even a destination permitting mounts must start dismounted
    assert.equal(beginSceneTransition(state, 100, 2, 256), true)
    assert.equal(state.world.status, 0)
    assert.equal(state.world.mount, '0')
    assert.equal(state.world.mount_status, 0)
    assert.equal(state.world.status_arg, '0')
    assert.equal(state.world.pendingMountExit, undefined)
    assert.equal(state.mountRideId, 'mount')
    state.world.status = 2
    state.world.status_arg = 'other'
    state.world.map_id = 104
    beginSceneTransition(state, 102, 3, 256)
    assert.equal(state.world.status, 2)
    assert.equal(state.world.status_arg, 'other')
})

test('login repairs retained riding in a table-forbidden scene but keeps valid big-world riding', () => {
    const f = fixture()
    try {
        const mount = f.state().pets.find((p) => p.config_id === 500022)
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 10401)), {
                status: 1,
                status_arg: mount.guid,
                mount: mount.guid,
                mount_status: 2,
                mountSyncVersion: 1,
            })
            s.mountRideId = mount.guid
            s.pets.find((p) => p.guid === mount.guid).roulette_pos = 1
            s.taskRecords = tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            s.tasks = []
        })
        f.call('EnterGame', { open_id: 'mount-data' }, {})
        assert.equal(f.state().world.map_id, 104)
        assert.equal(f.state().world.status, 0)
        assert.equal(f.state().world.mount, '0')
        assert.equal(f.state().world.mount_status, 0)
        assert.equal(f.state().mountRideId, mount.guid)
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 10045)), {
                status: 1,
                status_arg: mount.guid,
                mount: mount.guid,
                mount_status: 2,
                mountSyncVersion: 1,
            })
        })
        f.call('EnterGame', { open_id: 'mount-data' }, {})
        assert.equal(f.state().world.status, 1)
        assert.equal(f.state().world.mount, mount.guid)
    } finally {
        f.close()
    }
})
