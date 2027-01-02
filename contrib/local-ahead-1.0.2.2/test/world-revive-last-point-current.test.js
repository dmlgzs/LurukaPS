import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { heroBattleLimits, heroModules } from '../src/battle.js'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'

const config = configuration(),
    tables = new Tables(config.tables),
    protocol = new Protocol(config.base),
    ground = { x: 12345, y: 10500, z: -23456 },
    air = { x: 12400, y: -10000, z: -23500 }
function fixture(name) {
    let now = 1792814400000,
        seq = 1,
        session = {}
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => Math.floor(now / 1000) })
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
    }
    const login = () => {
        session = {}
        return call('EnterGame', { open_id: name })
    }
    login()
    const state = () => store.load(session.id).state,
        edit = (fn) => store.transact(session.id, 0, fn),
        move = (pos, is_ground, { stamp } = {}) => {
            now += 100
            const s = state(),
                manager = s.player.group_mgrs.find((entry) => entry.type === 1),
                control = manager.groups.find((entry) => entry.id === manager.cur_group).control
            return call('StateUpdate', {
                move_msg: {
                    map_id: s.world.map_id,
                    move: [
                        {
                            uuid: control,
                            info: {
                                pos,
                                angle: 45,
                                is_ground,
                                timestamp: stamp ?? String(now),
                                area_id: s.world.area_id ?? 0,
                            },
                        },
                    ],
                },
            })
        }
    return { store, game, call, login, state, edit, move, session: () => session, time: () => String(now) }
}
const worldPacket = (packets) => {
    const entry = protocol.byName.get('CSProtoWorldMapSync'),
        packet = packets.find((row) => row.id === entry.id)
    assert(packet, 'revive-at-last-point must publish a real world pose, not only an ACK')
    return protocol.decode(entry.rsp, packet.payload)
}
const battleInfos = (packets) => {
    const entry = protocol.byName.get('CSProtoObjBattleInfoSync')
    return packets
        .filter((row) => row.id === entry.id)
        .flatMap((row) => protocol.decode(entry.rsp, row.payload).infos)
}
const downAll = (f) =>
    f.edit((s) => {
        for (const info of s.player.heros_info.battle_infos) Object.assign(info, { hp: 0, alive_state: 1 })
    })

test('PAB_REVIVE_LAST_POINT revives the saved formation and returns it to the last accepted grounded pose', () => {
    const f = fixture('revive-normal')
    try {
        f.move(ground, 1)
        f.move(air, 0)
        downAll(f)
        const before = structuredClone(f.state()),
            packets = f.call('WorldMapActiveBehavior', { type: 2 }),
            after = f.state(),
            world = worldPacket(packets)
        assert.equal(world.cmd, 19)
        assert.equal(world.map_id, before.world.map_id)
        assert.deepEqual(world.map_info.players[0].move[0].pos, ground)
        assert.deepEqual(after.world.pos, ground)
        assert.equal(after.world.fall_recovery.pending.source, 'current-ground')
        for (const info of after.player.heros_info.battle_infos) {
            const hero = after.player.heros_info.heros.find((value) => value.guid === info.hero_id)
            if (!hero) continue
            const max = heroBattleLimits(heroModules(tables, after, hero))
            assert.equal(info.hp, max.hp)
            assert.equal(info.alive_state, 0)
        }
        const revived = battleInfos(packets)
        assert(revived.length > 0)
        assert(revived.every((info) => info.reason === 2 && info.alive_state === 0))
    } finally {
        f.store.close()
    }
})

test('without a grounded record the same last-point chain selects a real entry birth and repeats idempotently', () => {
    const f = fixture('revive-birth')
    try {
        downAll(f)
        const point = f.state().world.point_id,
            expected = tables.position(tables.find('world_borthpos', point)).pos,
            first = f.call('WorldMapActiveBehavior', { type: 2 }),
            saved = structuredClone(f.state().world.fall_recovery)
        assert.deepEqual(f.state().world.pos, expected)
        assert.equal(f.state().world.fall_recovery.pending.source, point ? 'entry-birth' : 'scene-main-birth')
        const second = f.call('WorldMapActiveBehavior', { type: 2 })
        assert.deepEqual(f.state().world.fall_recovery.pending, saved.pending)
        assert.deepEqual(worldPacket(first).map_info.players[0].move[0].pos, expected)
        assert.deepEqual(worldPacket(second).map_info.players[0].move[0].pos, expected)
    } finally {
        f.store.close()
    }
})

test('unknown active behavior types stay rejected and never move or heal', () => {
    const f = fixture('revive-invalid')
    try {
        f.move(ground, 1)
        downAll(f)
        const before = structuredClone(f.state())
        for (const type of [0, 4, 99])
            assert.throws(
                () => f.call('WorldMapActiveBehavior', { type }),
                (error) => error.code === ErrorCode.InvalidProtoID,
            )
        assert.deepEqual(f.state(), before)
    } finally {
        f.store.close()
    }
})

test('9102 type2 shares the exact accepted revival of the 9118 chain and adds only the last-point recovery', () => {
    const f = fixture('revive-chain')
    try {
        f.move(ground, 1)
        downAll(f)
        const before = structuredClone(f.state()),
            two = f.call('WorldMapActiveBehavior', { type: 2 }),
            afterTwo = f.state()
        downAll(f)
        const nine = f.call('WorldMapPlayerRevive'),
            afterNine = f.state()
        const reviveInfos = (packets) => {
            const entry = protocol.byName.get('CSProtoObjBattleInfoSync')
            return packets
                .filter((row) => row.id === entry.id)
                .flatMap((row) => protocol.decode(entry.rsp, row.payload).infos)
                .filter((info) => info.reason === 2)
        }
        assert(reviveInfos(two).length > 0)
        assert.deepEqual(reviveInfos(two), reviveInfos(nine))
        assert.deepEqual(
            afterTwo.player.heros_info.battle_infos.map((info) => [info.hero_id, info.hp, info.alive_state]),
            afterNine.player.heros_info.battle_infos.map((info) => [info.hero_id, info.hp, info.alive_state]),
        )
        assert.deepEqual(afterTwo.world.pos, ground, 'type2 returns to the last point')
        assert.deepEqual(afterNine.world.pos, before.world.pos, '9118 does not move the player')
    } finally {
        f.store.close()
    }
})

test('a shared-run participant revives only their own formation at their last point', () => {
    const f = sharedSceneFixture()
    try {
        for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
        f.call(1, 'WorldObjInteract', {
            objs: [
                {
                    obj: { obj_id: f.compiled.stages[0].row.id, complete: true, state_data: { step: 1, complete: true } },
                },
            ],
        })
        const peerBefore = structuredClone(f.state(1))
        f.store.transact(f.id(0), 0, (s) => {
            for (const info of s.player.heros_info.battle_infos) Object.assign(info, { hp: 0, alive_state: 1 })
        })
        const packets = f.call(0, 'WorldMapActiveBehavior', { type: 2 }),
            own = f.state(0)
        assert(own.player.heros_info.battle_infos.every((info) => info.alive_state === 0))
        assert.equal(own.world.fall_recovery.pending.source, 'entry-birth')
        assert.deepEqual(own.world.pos, tables.position(tables.find('world_borthpos', own.world.point_id)).pos)
        assert.deepEqual(f.state(1), peerBefore, 'a personal revival must not rewrite the peer profile')
        assert(packets.some((packet) => packet.id === f.protocol.byName.get('CSProtoWorldMapSync').id))
    } finally {
        f.close()
    }
})

test('a new login does not reuse the previous connection pose, but the saved revive still resolves a current point', () => {
    const f = fixture('revive-relogin')
    try {
        f.move(ground, 1)
        downAll(f)
        f.login()
        downAll(f)
        f.call('WorldMapActiveBehavior', { type: 2 })
        assert.notDeepEqual(f.state().world.pos, ground)
        assert(['entry-birth', 'scene-main-birth', 'active-checkpoint'].includes(f.state().world.fall_recovery.pending.source))
        const info = f.state().player.heros_info.battle_infos[0]
        assert.equal(info.alive_state, 0)
        assert(info.hp > 0)
    } finally {
        f.store.close()
    }
})
