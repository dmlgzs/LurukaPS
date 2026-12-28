import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base),
    oldIds = ['216172782118284057', '216172782118284055', '216172782118284056']

test('published old-map10737 reports are read-only no-ops and mixed current reports retain validation and atomicity', () => {
    const store = new Store(':memory:', { flushIntervalMs: 60000 }),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1
    const call = (name, request = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, request) })
        },
        state = () => store.load(session.id).state,
        sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
    try {
        call('EnterGame', { open_id: 'retired-monster-scene-current' })
        store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('TryCreateWorldObj', { objs: oldIds })
        for (const id of oldIds)
            assert.equal(
                state().combatEnemyPresentations[100][id].pack_id,
                310036,
                'actual source admission must precede retirement',
            )
        call('EnterWorldMap', { map_id: 101, point_id: 10110 })
        const before = state(),
            saved = sql(),
            token = store.readCacheToken(session.id),
            logs = store.db.prepare('SELECT count(*) AS n FROM request_log').get().n,
            report = { infos: oldIds.map((tar_id) => ({ tar_id, scene: 2 })) }
        assert.deepEqual(call('MonsterSceneChange', report), [])
        assert.deepEqual(
            state(),
            before,
            'a retired-only batch must not allocate a destination combat context or telemetry dictionary',
        )
        assert.equal(store.readCacheToken(session.id), token)
        assert.deepEqual(sql(), saved)
        assert.equal(store.db.prepare('SELECT count(*) AS n FROM request_log').get().n, logs)

        const currentRow = tables
            .get('worldmap_101')
            .find((row) => tables.find('world_spawner', row.spawnerId)?.objectType === 50)
        assert(currentRow)
        const current = ((3n << 56n) | BigInt(currentRow.id)).toString(),
            entities = structuredClone(state().combat?.entities ?? {})
        call('MonsterSceneChange', { infos: [report.infos[0], { tar_id: current, scene: 3 }, report.infos[1]] })
        assert.equal(state().combat.monsterScenes[current].scene, 3)
        for (const id of oldIds) assert.equal(state().combat.monsterScenes[id], undefined)
        assert.deepEqual(state().combat.entities, entities, 'scene telemetry must not create monsters or heal HP')
        const accepted = state(),
            unknown = ((3n << 56n) | (1n << 32n) | 4500247n).toString()
        assert.equal(accepted.combatEnemyPresentations[100][unknown], undefined)
        assert.throws(
            () =>
                call('MonsterSceneChange', {
                    infos: [
                        { tar_id: current, scene: 1 },
                        { tar_id: unknown, scene: 2 },
                    ],
                }),
            { code: ErrorCode.InvalidArgument },
        )
        assert.deepEqual(state(), accepted, 'unknown actors still reject the complete mixed batch')
        assert.throws(() => {
            const entry = protocol.byName.get('CSProtoMonsterSceneChange')
            // Bypass only the test-side enum verifier to exercise the server's
            // handling of an unknown enum number in real protobuf bytes.
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: Buffer.from(
                    protocol
                        .type(entry.req)
                        .encode({ infos: [{ tar_id: oldIds[0], scene: 99 }] })
                        .finish(),
                ),
            })
        }, /Invalid monster scene/)
        assert.deepEqual(state(), accepted)
        assert.deepEqual(sql(), saved, 'valid memory telemetry and rejected batches must not add SQL writes')
    } finally {
        store.close()
    }
})
