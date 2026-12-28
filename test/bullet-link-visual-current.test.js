import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'
const snapshot = (f) => ({
    loaded: structuredClone(f.store.load(f.session.id)),
    player: f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
    requests: f.store.db.prepare('SELECT * FROM request_log ORDER BY id').all(),
    sequences: f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
})

test('current pet500247 skill507114 link Add can precede11108 and relays11159 without creating authoritative nodes', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    const game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let sequence = 1
    const frame = (name, request = {}) => {
        const p = protocol.byName.get('CSProto' + name)
        return { id: p.id, seq: sequence++, payload: p.req ? protocol.encode(p.req, request) : Buffer.alloc(0) }
    }
    const call = (name, request) => game.dispatch(session, frame(name, request))
    const f = { store, session }
    try {
        call('EnterGame', { open_id: 'current-bullet-link507114' })
        assert(String(tables.find('pet', 500247).skillList).split('|').includes('1#507114#1'))
        // Real current factory qualification, not a default starter entitlement.
        store.transact(session.id, 0, (state) =>
            grantRewards(tables, state, [{ itemtype: 5, itemid: 500247, itemnum: 2 }]),
        )
        const state = store.load(session.id).state,
            owner = state.pets.find((p) => p.config_id === 500247).guid,
            other = state.pets.filter((p) => p.config_id === 500247)[1].guid,
            bullet = (index) => ((16n << 56n) | (BigInt(index) << 32n) | BigInt(session.id)).toString(),
            parent = bullet(301),
            first = bullet(302),
            second = bullet(303),
            request = {
                uid: owner,
                bullet_uid: parent,
                node: { node_id: 1, data: { target_uid: first, pos: { x: 12, y: 0, z: -8 } } },
            }
        // A fresh client may reuse these entity IDs after a same-map entry.
        // The old saved records are an explicit checkpoint, not current11108.
        store.transact(session.id, 0, (saved) => {
            saved.combat ??= { map_id: saved.world.map_id, entities: {}, skills: {}, elements: {}, bullets: {} }
            saved.combat.bullets[parent] = {
                unit_id: other,
                info: { bullet_id: parent, config_id: 50711403, skill_id: 507114 },
                op_time: '1799999999000',
                updated_at: 1800000000,
                source_scope: {
                    version: 1,
                    map: saved.world.map_id,
                    entry: saved.world.bulletSourceEpoch,
                    scene: saved.world.eventEpoch ?? 0,
                    connection: '0'.repeat(64),
                },
            }
            saved.combat.bullets[first] = {
                unit_id: other,
                info: { bullet_id: first, config_id: 50711402, skill_id: 507114 },
                op_time: '1799999999000',
                updated_at: 1800000000,
            }
        })
        const before = snapshot(f),
            pending = store.pending.get(session.id),
            requestFrame = frame('AddBulletBattleLinkNode', request)
        assert.equal(before.loaded.state.combat.bullets[parent].unit_id, other)
        const encode = protocol.encode.bind(protocol)
        let failedEncode = 0
        protocol.encode = (name, value) => {
            if (name.endsWith('AddBulletBattleLinkNode') && ++failedEncode === 1) throw Error('link11159 encoding')
            return encode(name, value)
        }
        try {
            assert.throws(() => game.dispatch(session, requestFrame), /link11159 encoding/)
        } finally {
            protocol.encode = encode
        }
        assert.equal(failedEncode, 1)
        assert.deepEqual(snapshot(f), before)
        assert.strictEqual(store.pending.get(session.id), pending)
        const early = game.dispatch(session, requestFrame)
        assert.deepEqual(
            early.map((r) => r.id),
            [11159],
        )
        assert.deepEqual(early[0].audience, { kind: 'map', map: state.world.map_id, sender: session.id })
        const earlyValue = protocol.decode('AddBulletBattleLinkNode', early[0].payload)
        assert.equal(earlyValue.uid, owner)
        assert.equal(earlyValue.bullet_uid, parent)
        assert.equal(earlyValue.node.data.target_uid, first)
        assert.equal(earlyValue.node.data.type ?? 0, 0)
        assert.deepEqual(earlyValue.node.data.pos, request.node.data.pos)
        assert.deepEqual(
            snapshot(f),
            before,
            'early visual Add preserves legacy combat and creates no nodes or receipts',
        )
        assert.strictEqual(store.pending.get(session.id), pending)
        // Exact current executable profile:50711401 action3 creates link50711403
        // and two target50711402 bullets. This is protocol simulation, not Unity.
        call('CreateBullet', {
            unit_id: owner,
            bullet_info: [
                { bullet_id: parent, config_id: 50711403, skill_id: 507114 },
                { bullet_id: first, config_id: 50711402, skill_id: 507114 },
                { bullet_id: second, config_id: 50711402, skill_id: 507114 },
            ],
            op_time: '1800000000000',
        })
        const registered = snapshot(f),
            pendingRegistered = store.pending.get(session.id)
        assert.equal(registered.loaded.state.combat.bullets[parent].unit_id, owner)
        assert.equal(registered.loaded.state.combat.bullets[parent].source_scope.entry, state.world.bulletSourceEpoch)
        assert.notEqual(registered.loaded.state.combat.bullets[parent].source_scope.connection, '0'.repeat(64))
        assert.throws(
            () => call('AddBulletBattleLinkNode', { ...request, uid: other }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.deepEqual(snapshot(f), registered)
        assert.strictEqual(store.pending.get(session.id), pendingRegistered)
        assert.throws(
            () =>
                call('CreateBullet', {
                    unit_id: other,
                    bullet_info: [{ bullet_id: parent, config_id: 50711403, skill_id: 507114 }],
                    op_time: '1800000000000',
                }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.deepEqual(snapshot(f), registered)
        assert.strictEqual(store.pending.get(session.id), pendingRegistered)
        assert.throws(
            () => call('AddBulletBattleLinkNode', { ...request, uid: '0' }),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        assert.deepEqual(snapshot(f), registered)
        const after = call('AddBulletBattleLinkNode', {
            uid: owner,
            bullet_uid: parent,
            node: { node_id: 2, data: { type: 0, target_uid: second } },
        })
        assert.deepEqual(
            after.map((r) => r.id),
            [11159],
        )
        assert.equal(protocol.decode('AddBulletBattleLinkNode', after[0].payload).node.data.target_uid, second)
        assert.deepEqual(snapshot(f), registered)
        assert.strictEqual(store.pending.get(session.id), pendingRegistered)
        assert(!game.handlers.has(11160) && !game.handlers.has(11162))
        const nextSession = { token: session.token },
            entry = frame('EnterGame', { open_id: 'current-bullet-link507114' })
        game.dispatch(nextSession, entry)
        Object.assign(session, nextSession)
        const reentered = snapshot(f)
        assert(reentered.loaded.state.world.bulletSourceEpoch > registered.loaded.state.world.bulletSourceEpoch)
        assert.equal(
            reentered.loaded.state.combat.bullets[parent].unit_id,
            owner,
            'entry does not clear the whole old combat',
        )
        const takeoverAdd = call('AddBulletBattleLinkNode', { ...request, uid: other })
        assert.deepEqual(
            takeoverAdd.map((r) => r.id),
            [11159],
            'old-scope owner cannot reject current visual Add',
        )
        assert.deepEqual(snapshot(f), reentered)
        call('CreateBullet', {
            unit_id: other,
            bullet_info: [
                { bullet_id: parent, config_id: 50711403, skill_id: 507114 },
                { bullet_id: first, config_id: 50711402, skill_id: 507114 },
            ],
            op_time: '1800000000001',
        })
        const taken = snapshot(f)
        assert.equal(taken.loaded.state.combat.bullets[parent].unit_id, other)
        assert.equal(
            taken.loaded.state.combat.bullets[parent].source_scope.entry,
            reentered.loaded.state.world.bulletSourceEpoch,
        )
    } finally {
        store.close()
    }
})
