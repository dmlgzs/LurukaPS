import test from 'node:test'
import assert from 'node:assert/strict'
import source from '../configs/playable-enemies.json' with { type: 'json' }
import { petModelFixture } from './pet-model-fixture.js'
import { playableEnemyAsset } from '../src/playable-enemy-assets.js'
import { tableExportManifest } from '../src/table-source.js'

test('every playable with enemies names them through 9136', (t) => {
    const f = petModelFixture('playable-enemy-assets')
    t.after(() => f.store.close())
    const listed = tableExportManifest(f.tables).names.has('display_slots'),
        exported = new Map(source.playables.map((asset) => [asset.id, asset])),
        id = f.protocol.byName.get('CSProtoWorldObjEnemyInfo').id,
        ask = (play_id) => {
            const packets = f.call('WorldObjEnemyInfo', { play_id })
            return f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((packet) => packet.id === id).payload)
                .monster_info.monsters
        }
    let unchanged = 0,
        added = 0
    for (const { id } of f.tables.get('playable')) {
        const asset = playableEnemyAsset(f.tables, id),
            known = exported.get(id)
        if (!listed) assert.equal(asset, known)
        else if (asset === known) unchanged++
        else if (!known && asset.groups.length) added++
    }
    // The tables agree with the exported assets wherever both know a playable.
    if (listed) assert(unchanged > 580 && added > 30)
    const rows = f.tables
        .get('playable')
        .map((row) => playableEnemyAsset(f.tables, row.id))
        .filter((asset) => asset?.groups.length)
    for (const asset of rows.filter((_, index) => index % 9 === 0)) {
        const wanted = asset.groups.flatMap((group) =>
            group.enemies.map((_, slot) => [group.index, group.enemy_group, slot]),
        )
        assert.deepEqual(
            ask(asset.id).map((row) => [row.index, row.enemy_group, Number((BigInt(row.uuid) >> 32n) & 0xffffffn)]),
            wanted,
            String(asset.id),
        )
    }
})
