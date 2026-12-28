import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { worldEnemyRespawnSource } from '../src/world-enemy-respawn-state.js'
import { playerIsInBattle } from '../src/player-battle-state.js'
import { grantRewards } from '../src/rewards.js'
import { fundCurrentCombatActors, qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    world = new WorldObjectCatalog(tables),
    GROUP = 4500033

function fixture(name) {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        session = {}
    let now = 1800000000,
        seq = 1,
        damage = 1
    const game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0 })
    const call = (name, data = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game
            .dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
            .map((p) => ({ id: p.id, data: protocol.decode(protocol.byId.get(p.id).rsp, p.payload) }))
    }
    call('EnterGame', { open_id: name })
    const edit = (fn) => store.transact(session.id, now, fn),
        state = () => store.load(session.id).state
    edit((s) => {
        qualifyCurrentCombatWorld(tables, s)
        fundCurrentCombatActors(tables, s)
    })
    call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    call('MapLoadFinish')
    const manager = state().player.group_mgrs.find((row) => row.type === 1),
        hero = manager.groups.find((group) => group.id === manager.cur_group).control
    call('StateUpdate', {
        move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: world.object(100, GROUP).pos, angle: 0 } }] },
    })
    const group = worldEnemyRespawnSource(tables, state(), 100, GROUP)
    call('TryCreateWorldObj', { objs: group.members })
    const hit = (uuid, amount) =>
        call('BattleInfoReduce', {
            base_time: String(now * 1000),
            uint64_dic: [hero, uuid],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -amount,
                        dmg_inc_id: damage++,
                        verify_info: { op_time: '0' },
                    },
                },
            ],
        })
    return {
        ...group,
        state,
        engage: () =>
            call('ObjHatredIncSync', { inc: true, info: { id: group.root, player_obj_ids: [session.id] } }).find(
                (p) => p.id === 10805,
            ).data,
        fighting: () => playerIsInBattle(state()),
        catch(uuid) {
            hit(uuid, 1)
            edit((s) => grantRewards(tables, s, [{ itemtype: 3, itemid: 1000001, itemnum: 1 }]))
            const { catch_key } = call('CatchPetCard', {
                is_create: true,
                item_id: 1000001,
                client_param: '1',
            }).find((p) => p.data?.catch_key).data
            const packets = call('CatchPet', { tar_id: uuid, item_id: 1000001, catch_key })
            assert.equal(packets.find((p) => p.id === 10714).data.success, true)
            now += 2
            return packets
        },
        kill(uuid) {
            hit(uuid, 1)
            return hit(uuid, state().combat.entities[uuid].hp)
        },
        playOver: (uuid) => call('CatchPetPlayOver', { tar_id: uuid, day_weather: 1 }),
        relogin() {
            for (const key of Object.keys(session)) delete session[key]
            return [...call('EnterGame', { open_id: name }), ...call('MapLoadFinish')]
        },
        close: () => store.close(),
    }
}
const exits = (packets, root) =>
    packets.filter(
        (p) => (p.id === 10805 && !p.data.inc && p.data.info.id === root) || (p.id === 10807 && p.data.obj_id === root),
    ).length

test('catching the first member of a group does not end the fight with the others', () => {
    const f = fixture('caught-first')
    try {
        assert.equal(f.members.length, 3)
        assert.equal(f.members[0], f.root)
        f.engage()
        assert.equal(f.fighting(), true)
        assert.equal(exits(f.catch(f.root), f.root), 0)
        assert.equal(exits(f.playOver(f.root), f.root), 0)
        assert.equal(f.fighting(), true)
        assert.deepEqual(f.engage().info.player_obj_ids.length, 1, 'the group can still be engaged')
        // The fight ends exactly once, with the last member.
        assert.equal(exits(f.catch(f.members[1]), f.root), 0)
        assert.equal(exits(f.catch(f.members[2]), f.root), 0)
        assert.equal(exits(f.playOver(f.members[2]), f.root), 0, 'another animation is pending')
        assert.equal(exits(f.playOver(f.members[1]), f.root), 1)
        assert.equal(f.fighting(), false)
        assert.deepEqual(f.engage().info.player_obj_ids, [], 'an empty group stays retired')
    } finally {
        f.close()
    }
})

test('a group whose first member was caught before the fight can be fought and finished', () => {
    const f = fixture('caught-before')
    try {
        f.catch(f.root)
        assert.equal(f.engage().info.player_obj_ids.length, 1)
        assert.equal(f.fighting(), true)
        assert.equal(exits(f.kill(f.members[1]), f.root), 0)
        assert.equal(f.fighting(), true)
        assert.equal(exits(f.kill(f.members[2]), f.root), 1)
        assert.equal(f.fighting(), false)
    } finally {
        f.close()
    }
})

const lives = (packets, uuid) =>
    packets.filter((p) => p.id === 10009).flatMap((p) => p.data.infos.filter((info) => info.uuid === uuid))

test('the caught actor is removed when its catch animation ends, and only that actor', () => {
    const f = fixture('caught-removal')
    try {
        const [caught, other] = f.members
        f.engage()
        assert(!lives(f.catch(caught), caught).some((info) => info.alive_state === 1), 'the animation still needs it')
        const packets = f.playOver(caught),
            [info] = lives(packets, caught)
        assert.deepEqual([info.hp, info.alive_state], [0, 1])
        assert(packets.findIndex((p) => p.id === 10009) < packets.findIndex((p) => p.id === 11224))
        assert.equal(lives(packets, other).length, 0)
        const update = packets.find((p) => p.id === 9103 && p.data.cmd === 4).data.map_info.objs[0]
        assert.equal(update.active, true)
        assert.equal(update.complete, false)
        assert.deepEqual(update.expand_data.random_battle_group.world_indexes, [1, 2])
        assert.equal(f.state().combat.entities[caught].catch_finished, true)
        assert.equal(f.fighting(), true)
        // A repeat after a reconnect is still answered.
        assert.equal(f.playOver(caught).at(-1).data.tar_id, caught)
    } finally {
        f.close()
    }
})

test('a login after a catch whose animation never ended replays the removal', () => {
    const f = fixture('caught-relogin')
    try {
        const [caught, other] = f.members
        f.catch(caught)
        const packets = f.relogin()
        assert(lives(packets, caught).some((info) => info.hp === 0 && info.alive_state === 1))
        assert(!lives(packets, other).some((info) => info.alive_state === 1))
        assert(!packets.some((p) => p.id === 10729))
        const credited = structuredClone(f.state().player.sbag_infos)
        assert.equal(
            f.playOver(caught).filter((p) => p.id === 10729).length,
            1,
            'first outstanding play-over may be resent after reconnect',
        )
        assert(!f.playOver(caught).some((p) => p.id === 10729))
        assert.deepEqual(f.state().player.sbag_infos, credited)
    } finally {
        f.close()
    }
})
