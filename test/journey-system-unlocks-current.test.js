import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Store } from '../src/store.js'
import { Protocol } from '../src/protocol.js'
import { Game } from '../src/game.js'
import { journeyModel, journeyUnlocked } from '../src/journey.js'
import { preparedSystemAccess } from '../src/system-access.js'
import { ErrorCode } from '../src/error-codes.js'

const config = configuration(),
    tables = new Tables(config.tables)
function fixture(legacy) {
    const store = new Store(':memory:'),
        protocol = new Protocol(config.base),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        account = 'journey-systems-current-' + legacy
    store.login(account, (id, openId) => {
        const state = seedPlayer(tables, id, openId)
        if (legacy) delete state.starterProfile
        return state
    })
    let seq = 1,
        session = {}
    const call = (name, request = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
        })
    }
    call('EnterGame', { open_id: account })
    store.transact(session.id, 0, (state) => {
        // Private tab qualification checkpoint, not an earned first chapter.
        // Do not manufacture the three system-gated tasks or their targets.
        state.journey.tasks[20000] = { complete: true, claimed: true }
        state.journey.claimRevision++
    })
    session = {}
    const initial = call('EnterGame', { open_id: account }),
        state = () => store.load(session.id).state
    const decode = (packets, name) => {
        const e = protocol.byName.get(name),
            p = packets.find((p) => p.id === e.id)
        assert(p, name)
        return protocol.decode(e.rsp, p.payload)
    }
    return { store, protocol, game, session, call, initial, state, decode }
}
const card = (snapshot, id) => snapshot.journey_task.find((r) => r.task_id === id)

test('current journey12042 admits authoritative systems, preserves independent prerequisites and publishes unlock before a durable real claim', () => {
    const legacy = fixture(true),
        normal = fixture(false),
        model = journeyModel(tables)
    try {
        assert.equal(preparedSystemAccess(tables, legacy.state(), 165), true)
        assert(!(legacy.state().taskRecords ?? []).some((r) => r.task_id === 106010 && r.count > 0))
        const initial = legacy.decode(legacy.initial, 'SCProtoJourneySync')
        assert.equal(card(initial, 30031).task_is_unlock, true)
        assert.equal(card(initial, 30507).task_is_unlock, true)
        assert.equal(card(initial, 60201).task_is_unlock, false, 'independent106002/56 is still required')
        assert.equal(journeyUnlocked(model, legacy.state(), model.byTask.get(30031)), true)
        assert.equal(card(normal.decode(normal.initial, 'SCProtoJourneySync'), 30031).task_is_unlock, false)
        for (const f of [legacy, normal])
            f.store.transact(f.session.id, 0, (state) => {
                // Trusted aggregate-source checkpoint only; no reward/completion
                // receipts for30031 and no claim of ten actual harvests in this test.
                state.homeAggregateClaimProgress = { version: 1, count: 10, revision: 1 }
            })
        const locked = normal.store.load(normal.session.id)
        assert.throws(
            () => normal.call('JourneyTaskFinish', { u32s: [30031] }),
            (e) => e.code === ErrorCode.JourneyTypeLock,
        )
        assert.deepEqual(normal.store.load(normal.session.id), locked)
        const before = legacy.store.load(legacy.session.id),
            encode = legacy.protocol.encode.bind(legacy.protocol),
            schema = legacy.protocol.byName.get('CSProtoJourneyTaskFinish').rsp
        try {
            legacy.protocol.encode = (name, value) => {
                if (name === schema && value.rewards?.length) throw Error('journey system reward codec')
                return encode(name, value)
            }
            assert.throws(() => legacy.call('JourneyTaskFinish', { u32s: [30031] }), /journey system reward codec/)
            assert.deepEqual(legacy.store.load(legacy.session.id), before)
        } finally {
            legacy.protocol.encode = encode
        }
        const claimed = legacy.call('JourneyTaskFinish', { u32s: [30031] }),
            rewards = legacy.decode(claimed, 'CSProtoJourneyTaskFinish').rewards
        assert(rewards.some((r) => r.itemtype === 10 && r.itemid === 2 && r.itemnum === 1000))
        assert.equal(legacy.state().player.basic_info.gold, before.state.player.basic_info.gold + 1000)
        assert.equal(legacy.state().journey.targets[2030031].claimed, true)
        assert.equal(legacy.state().journey.tasks[30031].claimed, true)
        assert.deepEqual(legacy.state().systemUnlockProgress, before.state.systemUnlockProgress)
        assert.deepEqual(
            legacy.decode(legacy.call('JourneyTaskFinish', { u32s: [30031] }), 'CSProtoJourneyTaskFinish').rewards,
            [],
        )

        normal.store.transact(normal.session.id, 0, (state) => {
            // A legitimate current-level and independent-node leaf checkpoint.
            // Keep5004 locked until the ordinary dispatcher publishes the change.
            state.player.basic_info.lv = 20
            state.tasks = [{ task_id: 106002, finish_nodes: [56], nodes: [] }]
        })
        assert.equal(preparedSystemAccess(tables, normal.state(), 5004), false)
        const priorUnlock = normal.store.load(normal.session.id),
            nativeEncode = normal.protocol.encode.bind(normal.protocol),
            journeySchema = normal.protocol.byName.get('SCProtoJourneySync').rsp
        try {
            normal.protocol.encode = (name, value) => {
                if (name === journeySchema && card(value, 60201)?.task_is_unlock)
                    throw Error('journey published unlock codec')
                return nativeEncode(name, value)
            }
            assert.throws(() => normal.call('GetRechargePopupData'), /journey published unlock codec/)
            assert.deepEqual(normal.store.load(normal.session.id), priorUnlock)
        } finally {
            normal.protocol.encode = nativeEncode
        }
        const unlocked = normal.call('GetRechargePopupData'),
            syncId = normal.protocol.byName.get('SCProtoJourneySync').id,
            systemId = normal.protocol.byName.get('CSProtoUnLockSync').id
        assert.equal(preparedSystemAccess(tables, normal.state(), 5004), true)
        assert.equal(unlocked.filter((p) => p.id === syncId).length, 1, 'replace any stale pre-unlock snapshot')
        assert(unlocked.findIndex((p) => p.id === systemId) < unlocked.findIndex((p) => p.id === syncId))
        assert.equal(card(normal.decode(unlocked, 'SCProtoJourneySync'), 60201).task_is_unlock, true)
        assert(
            !normal.call('GetRechargePopupData').some((p) => p.id === syncId),
            'stable system status does not republish',
        )
        normal.store.flushPending()
        const saved = JSON.parse(
            normal.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(normal.session.id).state,
        )
        assert.equal(preparedSystemAccess(tables, saved, 5004), true)
    } finally {
        legacy.store.close()
        normal.store.close()
    }
})
