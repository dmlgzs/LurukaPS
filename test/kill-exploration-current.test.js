import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { recordExplorationKill } from '../src/kill-exploration.js'

test('accepted world HP0 credits20/25 exploration after life sync, including pet final blows, atomically and durably once', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        session = {}
    let sequence = 1,
        millis = 1800000000000
    const game = new Game(protocol, store, tables, {
        clock: () => Math.floor(millis / 1000),
        arenaClockMs: () => millis,
    })
    const call = (name, data = {}, peer = session) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(peer, {
            id: e.id,
            seq: sequence++,
            payload: e.req ? protocol.encode(e.req, data) : Buffer.alloc(0),
        })
    }
    const state = () => store.load(session.id).state,
        disk = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
    const target = (enemyId) => {
        for (const row of tables.get('worldmap_100')) {
            if (row.appearCond || row.disappearCond || tables.find('world_spawner', row.spawnerId)?.objectType !== 50)
                continue
            const group = tables.find('world_enemy_group', row.expandId),
                packs = String(group?.enemyList ?? '')
                    .split('|')
                    .map(Number)
            const slot = packs.findIndex((p) => tables.find('enemy_pack', p)?.enemyId === enemyId)
            if (slot >= 0) return { row, guid: ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString() }
        }
        assert.fail('Missing current unconditional target source')
    }
    try {
        call('EnterGame', { open_id: 'kill-exploration-current' })
        store.transact(session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            fundCurrentCombatActors(tables, s)
        })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        call('GMCommand', { command: Buffer.from('give 5 500001 1').toString('base64') })
        const manager = state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control,
            pet = state().pets[0].guid,
            rare = target(400069),
            elite = target(320014)
        call('WearPet', { hero_guid: hero, pet_guid: pet })
        const priorExperience = state().exploration.map_info.find((r) => r.map_id === 100)?.exp ?? 0
        assert.equal(priorExperience, 25, 'the real acquisition path has already credited the owned-pet goal')
        const admit = (enemy) => {
            const pos = enemy.row.position.split('|').map((n) => Math.round(Number(n) * 100))
            call('StateUpdate', {
                move_msg: {
                    map_id: 100,
                    move: [{ uuid: hero, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
                },
            })
            call('TryCreateWorldObj', { objs: [enemy.guid] })
        }
        const hit = (source, enemy, amount) => {
            millis += 2
            return call('BattleInfoReduce', {
                base_time: String(millis),
                uint64_dic: [source, enemy.guid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: amount } }],
            })
        }
        admit(rare)
        const definition = enemyDefinition(tables, state(), rare.guid),
            negative = structuredClone(state()),
            corpse = { ...definition, uuid: rare.guid, hp: 0, alive_state: 1 }
        assert.equal(recordExplorationKill(tables, negative, { ...corpse, captured: true }, 1800000000), false)
        negative.world.map_id = 6219
        negative.combat.map_id = 6219
        assert.equal(
            recordExplorationKill(tables, negative, corpse, 1800000000),
            false,
            'dungeon HP0 is not a world kill',
        )
        assert(!hit(hero, rare, -1).some((p) => p.id === 9125))
        const before = structuredClone(state()),
            beforeDisk = disk(),
            publisher = game.packet
        try {
            game.packet = function (name, data, ...args) {
                if (name === 'CSProtoWorldExplorationSync') throw Error('kill-exploration-encode')
                return publisher.call(this, name, data, ...args)
            }
            assert.throws(() => hit(pet, rare, -definition.max_hp), /kill-exploration-encode/)
        } finally {
            game.packet = publisher
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), beforeDisk)
        const dead = hit(pet, rare, -definition.max_hp),
            progress = dead.find((p) => p.id === 9125)
        assert(progress)
        assert(
            dead.findIndex((p) => p.id === 10009 && decode(p).infos.some((r) => r.uuid === rare.guid && r.hp === 0)) <
                dead.indexOf(progress),
        )
        const hurtEcho = dead.findIndex((p) => p.id === 10706)
        assert(
            hurtEcho >= 0 && hurtEcho < dead.indexOf(progress),
            'the current hurt callback precedes exploration completion',
        )
        assert.deepEqual(decode(progress).mission_info, [{ exploration_id: 100001301, num: 1, complete: true }])
        assert.equal(state().combat.entities[rare.guid].final_blow_guid, pet)
        assert(
            JSON.parse(disk().state).exploration.mission_info.some((m) => m.exploration_id === 100001301 && m.complete),
            'new exploration completion is durable without waiting for the ordinary damage flush',
        )
        const revision = disk().revision
        assert(!hit(pet, rare, -1).some((p) => p.id === 9125))
        assert.equal(disk().revision, revision)
        admit(elite)
        hit(hero, elite, -enemyDefinition(tables, state(), elite.guid).max_hp)
        const exploration = state().exploration
        assert(exploration.mission_info.some((m) => m.exploration_id === 100001801 && m.complete))
        assert.equal(exploration.map_info.find((r) => r.map_id === 100).exp, priorExperience + 45)
        call('EnterGame', { open_id: 'kill-exploration-current' }, {})
        assert.deepEqual(state().exploration, exploration)
    } finally {
        store.close()
    }
})
