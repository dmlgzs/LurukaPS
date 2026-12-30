import { fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Protocol } from '../src/protocol.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'

const config = configuration(),
    tables = new Tables(config.tables),
    protocol = new Protocol(config.base)

function fixture(name) {
    const store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1
    const call = (method, value = {}) => {
        const entry = protocol.byName.get('CSProto' + method)
        return game.dispatch(session, {
            id: entry.id,
            seq: seq++,
            payload: protocol.encode(entry.req, value),
        })
    }
    call('EnterGame', { open_id: name })
    store.transact(session.id, 0, (state) => {
        state.tasks = []
        fundCurrentCombatActors(tables, state)
    })
    const state = () => store.load(session.id).state,
        heroes = state().player.heros_info.heros
    assert(heroes.length >= 2)
    const element = tables.get('skillsub_ele_value').find((row) => row.elementId > 0)
    assert(element)
    const uniqueId = '9007199254740993',
        related = '9007199254740995',
        ids = [heroes[0].guid, heroes[1].guid, uniqueId, String(element.elementId), related]
    const add = () =>
        call('BattleInfoReduce', {
            base_time: '1800000000500',
            uint64_dic: ids,
            battle_info: [
                {
                    element_info: {
                        op: 1,
                        tar_id: '1',
                        uniqueId: '3',
                        verify_info: {
                            battle_index: '9007199254740997',
                            related_index: '5',
                            source_type: 2,
                            source_id: String(element.elementId),
                            op_time: '15',
                        },
                        buff: {
                            cfg_id: 4,
                            attacker_id: '1',
                            executor_id: '1',
                            creator_id: '2',
                            begin_time: '25',
                            layer: 1,
                        },
                    },
                },
            ],
        })
    return { store, session, game, state, call, add, uniqueId, heroes }
}

test('current element battle link add/update/delete relays visual nodes for the recorded element owner', () => {
    const f = fixture('current-element-link-visual')
    try {
        assert(f.game.handlers.has(11152) && f.game.handlers.has(11154) && f.game.handlers.has(11156))
        f.add()
        const owner = f.heroes[0].guid,
            creator = f.heroes[1].guid,
            saved = f.state().combat.elements[f.uniqueId]
        assert.equal(saved.tar_id, owner)
        assert.equal(saved.buff.creator_id, creator)
        const add = {
            uid: owner,
            elem_uid: f.uniqueId,
            node: { node_id: 1, data: { target_uid: creator, pos: { x: 12, y: 0, z: -8 } } },
        }
        const beforeUnknown = structuredClone(f.state())
        assert.throws(
            () => f.call('AddElementBattleLinkNode', { ...add, elem_uid: '9007199254740999' }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.deepEqual(f.state(), beforeUnknown)
        assert.throws(
            () => f.call('AddElementBattleLinkNode', { ...add, uid: '0' }),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        assert.deepEqual(f.state(), beforeUnknown)
        const added = f.call('AddElementBattleLinkNode', add).filter((packet) => packet.id === 11153)
        assert.equal(added.length, 1)
        assert.deepEqual(added[0].audience, { kind: 'map', map: f.state().world.map_id, sender: f.session.id })
        const addedValue = protocol.decode('AddElementBattleLinkNode', added[0].payload)
        assert.equal(addedValue.uid, owner)
        assert.equal(addedValue.elem_uid, f.uniqueId)
        assert.equal(addedValue.node.node_id, 1)
        assert.equal(addedValue.node.data.target_uid, creator)
        assert.deepEqual(addedValue.node.data.pos, add.node.data.pos)
        assert.deepEqual(f.state().combat.elements[f.uniqueId].link_nodes[1], {
            node_id: 1,
            data: { target_uid: creator, pos: { x: 12, y: 0, z: -8 } },
        })
        const updated = f
            .call('UpdateElementBattleLinkNode', {
                uid: creator,
                elem_uid: f.uniqueId,
                node_id: 1,
                data: { type: 0, target_uid: owner },
            })
            .filter((packet) => packet.id === 11157)
        assert.equal(updated.length, 1)
        assert.equal(protocol.decode('UpdateElementBattleLinkNode', updated[0].payload).data.target_uid, owner)
        assert.deepEqual(f.state().combat.elements[f.uniqueId].link_nodes[1], {
            node_id: 1,
            data: { type: 0, target_uid: owner },
        })
        const deleted = f
            .call('DelElementBattleLinkNode', {
                uid: owner,
                elem_uid: f.uniqueId,
                node_id: 1,
            })
            .filter((packet) => packet.id === 11155)
        assert.equal(deleted.length, 1)
        assert.equal(f.state().combat.elements[f.uniqueId].link_nodes[1], undefined)
        const beforeMissing = structuredClone(f.state())
        assert.throws(
            () =>
                f.call('UpdateElementBattleLinkNode', {
                    uid: owner,
                    elem_uid: f.uniqueId,
                    node_id: 1,
                    data: { target_uid: creator },
                }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.deepEqual(f.state(), beforeMissing)
    } finally {
        f.store.close()
    }
})
