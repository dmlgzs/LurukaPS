import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Store } from './store.js'
import { sealSession, openSession, sessionSnapshotCodec } from './session-snapshot.js'
import { standalone, runtimeBase } from './runtime-paths.js'
import { Protocol } from './protocol.js'
import resourceProbe from '../configs/reward-sources.json' with { type: 'json' }

// Explicit CLI self-check only. Never consult configuration().database.
export async function checkRuntime() {
    const protocol = new Protocol(runtimeBase),
        message = { objs: ['216172782113783809', '18446744073709551615'] },
        wire = protocol.encode('cs.CSTryCreateWorldObj', message)
    assert.deepEqual(protocol.decode('cs.CSTryCreateWorldObj', wire), message)
    const bytes = new Uint8Array([1, 2, 3])
    const snapshot = sealSession({ wire: bytes, large: 9007199254740993n })
    bytes[0] = 9
    const first = openSession(snapshot)
    assert.deepEqual([...first.wire], [1, 2, 3])
    first.wire[1] = 8
    assert.deepEqual([...openSession(snapshot).wire], [1, 2, 3])
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-runtime-'))
    let store
    try {
        store = new Store(path.join(directory, 'check.sqlite'), { layoutVersion: 5 })
        const { id } = store.login('runtime-check', () => ({
            player: { basic_info: { id: 1 } },
            world: { map_id: 100 },
            combat: { energyTrace: [] },
        }))
        store.setOnline(id, true, 'runtime-check')
        store.transact(
            id,
            1,
            (state) => {
                state.world.area_id = 5
            },
            { defer: true },
        )
        await store.flushDeferred()
        assert.equal(store.load(id).state.world.area_id, 5)
        assert.throws(
            () =>
                store.transact(id, 2, (state) => {
                    state.world.area_id = 6
                    throw Error('runtime-rollback')
                }),
            /runtime-rollback/,
        )
        assert.equal(store.load(id).state.world.area_id, 5)
        return {
            runtime: process.versions.bun ? 'bun' : 'node',
            aot: standalone,
            codec: sessionSnapshotCodec,
            snapshots: true,
            sqlite: true,
            writer: true,
            rollback: true,
            protocolCodecs: protocol.staticCodecs,
            resourceProbe: resourceProbe.taskComplete,
        }
    } finally {
        await store?.close()
        for (const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, name))
        fs.rmdirSync(directory)
    }
}
