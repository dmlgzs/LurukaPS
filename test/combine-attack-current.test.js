import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { enemyHpView } from '../src/enemy-hp-phases.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'

test('current ordinary combine returns release zero and accepts end after the admitted monster dies', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        session = {}
    let nowMs = 1800000000000,
        seq = 1
    const game = new Game(protocol, store, tables, {
            clock: () => Math.floor(nowMs / 1000),
            arenaClockMs: () => nowMs,
            gmEnabled: true,
        }),
        call = (name, data = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, data) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)
    try {
        call('EnterGame', { open_id: 'ordinary-combine-current' })
        assert.equal(state().starterProfile.mode, 'normal')
        // Independent admitted post-tutorial checkpoint, not a story replay.
        store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const manager = state().player.group_mgrs.find((m) => m.type === 1),
            formation = manager.groups.find((g) => g.id === manager.cur_group),
            hero = formation.control
        call('GMCommand', { command: Buffer.from('give 5 500001 1').toString('base64') })
        const pet = state().pets.find((p) => p.config_id === 500001).guid
        call('WearPet', { hero_guid: hero, pet_guid: pet })
        const fixed = currentFixedGroup(tables, state(), { minHp: 3 }),
            target = fixed.ids[0],
            [x, y, z] = fixed.row.position.split('|').map((n) => Math.round(Number(n) * 100)),
            request = { attack_id: hero, target_id: target }
        call('StateUpdate', {
            move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
        })
        const appeared = call('TryCreateWorldObj', { objs: fixed.ids }),
            hp = enemyDefinition(tables, state(), target).max_hp
        assert(hp > 0)
        const definition = enemyDefinition(tables, state(), target),
            view = enemyHpView(definition, hp)
        assert(
            appeared.some((p) => p.id === 10009 && decode(p).infos.some((r) => r.uuid === target && r.hp === view.hp)),
        )
        if (view.phase !== undefined)
            assert(
                appeared.some(
                    (p) => p.id === 10010 && decode(p).infos.some((r) => r.uuid === target && r.max_hp === view.max_hp),
                ),
            )
        const before = state(),
            encode = protocol.encode
        protocol.encode = function (type, value) {
            if (type === protocol.byId.get(11216).rsp) throw new Error('combine ack encode failure')
            return encode.call(this, type, value)
        }
        assert.throws(() => call('CombineAttackBegin', request), /combine ack encode failure/)
        protocol.encode = encode
        assert.deepEqual(state(), before, 'failed response encoding rolls back the accepted begin')
        const begin = call('CombineAttackBegin', request),
            ack = begin.find((p) => p.id === 11216),
            broadcast = begin.find((p) => p.id === 11217)
        assert(ack)
        // proto3 omitted u32 has the same zero getter used by current IL060021db.
        assert.equal(decode(ack).u32 ?? 0, 0)
        assert.deepEqual(decode(broadcast), request)
        assert.equal(broadcast.audience.map, 100)
        const key = hero + ':' + target,
            accepted = state().combat.combineAttacks[key]
        assert.equal(accepted.begin_at, Math.floor(nowMs / 1000))
        nowMs += 2
        call('BattleInfoReduce', {
            base_time: String(nowMs),
            uint64_dic: [hero, target],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -hp } }],
        })
        for (
            let phase = 1;
            state().combat.entities[target].hp > 0 && phase < (definition.hp_phases?.length ?? 1);
            phase++
        ) {
            nowMs += 2
            call('BattleInfoReduce', {
                base_time: String(nowMs),
                uint64_dic: [hero, target],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -hp } }],
            })
        }
        assert.equal(state().combat.entities[target].hp, 0)
        assert.equal(state().combat.entities[target].alive_state, 1)
        const dead = structuredClone(state().combat.entities[target]),
            end = call('CombineAttackEnd', request)
        assert.deepEqual(decode(end.find((p) => p.id === 11219)), request)
        assert.equal(state().combat.combineAttacks[key].begin_at, accepted.begin_at)
        assert.equal(state().combat.combineAttacks[key].end_at, Math.floor(nowMs / 1000))
        assert.deepEqual(state().combat.entities[target], dead, 'ending combine does not revive or reset the target')
        const ended = state()
        assert.throws(() => call('CombineAttackEnd', { ...request, target_id: '1' }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(state(), ended, 'unknown cleanup target is still rejected without changing state')
    } finally {
        store.close()
    }
})
