import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { achievementCatalogue, achievementLedger, achievementPoints } from '../src/achievements.js'
import { savedDifferentEyesValue, recordDifferentEyesSave } from '../src/appearance-save-progress.js'
import { encodeAppearanceRgb } from './helpers/appearance-colors-current.js'

test('actual9805 saves indexed different eye colors and earns15081 once with atomic sync rollback and private cold persistence', () => {
    const name = 'saved-different-eyes-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-different-eyes-')), 'private.sqlite')
    let f = achievementFixture(name, file)
    const originalEncode = f.protocol.encode
    try {
        const row = f.tables.get('achievement').find((row) => row.finishCondition === '15081')
        assert(row && row.param === 1)
        const sex = f.state().player.basic_info.wardrobe.sex,
            presets = f.tables.get('color_formula').filter((r) => r.part === 3 && r.sex === sex),
            left = presets.find((r) => r.initial === 1),
            right = presets.find((r) => r.Id !== left.Id && r.color1 !== left.color1)
        assert(left && right)
        // Current ColorStringToInt uses RGB+1000000. LoadEyeColorsByIndex
        // uses four channels per eye, not half the length of a sparse patch.
        const colors = (row) =>
            [1, 2, 3, 4].map((i) => encodeAppearanceRgb(Number.parseInt(row[`color${i}`].slice(1), 16)))
        const request = (rightPreset) => ({
            sex,
            parts: [
                {
                    type: 3,
                    id: left.wardrobeId,
                    color_formular_ids: [left.Id, rightPreset.Id],
                    colors: [...colors(left), ...colors(rightPreset)].map((color_id, index) => ({ index, color_id })),
                },
            ],
        })
        const equal = request(left),
            different = request(right)
        const initial = f.state()
        const whiteAliases = structuredClone(initial)
        assert.equal(
            recordDifferentEyesSave(
                { tables: f.tables, state: whiteAliases, now: 1800000000 },
                {
                    parts: [
                        {
                            type: 3,
                            colors: [
                                { index: 0, color_id: 0 },
                                { index: 4, color_id: encodeAppearanceRgb(0xffffff) },
                            ],
                        },
                    ],
                },
            ),
            false,
            'different integer encodings of native white are still equal eye colors',
        )
        assert.deepEqual(whiteAliases, initial)
        const sparse = structuredClone(equal)
        sparse.parts[0].colors = sparse.parts[0].colors.slice(0, 4)
        f.call('PinchFaceDataUp', sparse)
        assert.equal(f.state().appearanceSaveProgress, undefined, 'missing right-eye channels are not heterochromia')
        f.call('PinchFaceDataUp', equal)
        assert.equal(achievementLedger(f.state()).entries[row.id]?.value ?? 0, 0)
        const before = f.state(),
            disk = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            points = achievementPoints(f.tables, before),
            response = f.protocol.byName.get('CSProtoAchievementSync').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === response) throw Error('different-eyes-achievement-codec')
            return originalEncode.call(this, type, ...args)
        }
        assert.throws(() => f.call('PinchFaceDataUp', different), /different-eyes-achievement-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(
            f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            disk,
        )
        f.protocol.encode = originalEncode
        const packets = f.call('PinchFaceDataUp', different)
        const receipt = achievementLedger(f.state()).entries[row.id]
        assert.equal(receipt.value, 1)
        assert(receipt.finishTime > 0)
        assert(achievementCatalogue(f.tables).rules.get(row.id).supported)
        const sync = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert(sync >= 0 && sync < packets.findIndex((p) => p.id === 9805))
        const wire = f.protocol.decode(response, packets[sync].payload).achievements.find((a) => a.id === row.id)
        assert.deepEqual(wire.count, [1])
        assert.equal(achievementPoints(f.tables, f.state()), points + row.achPoint)
        assert.deepEqual(f.state().player.sbag_infos, initial.player.sbag_infos)
        assert.deepEqual(f.state().player.group_mgrs, initial.player.group_mgrs)
        f.call('AchievementReward', { u32: row.id })
        assert.equal(achievementLedger(f.state()).entries[row.id].claimed, true)
        const fact = structuredClone(f.state().appearanceSaveProgress)
        assert(fact)
        const imported = structuredClone(f.state())
        delete imported.appearanceSaveProgress
        const importedBefore = structuredClone(imported)
        assert.equal(
            savedDifferentEyesValue(f.tables, imported, [15081]),
            0,
            'an existing appearance is not a save receipt',
        )
        assert.equal(
            recordDifferentEyesSave(
                { tables: f.tables, state: imported, now: 1800000000 },
                {
                    avatars: [{ avatar_type: 'head', avatar_url: 'project-3/playerdata/eyes.png' }],
                },
            ),
            false,
        )
        assert.deepEqual(imported, importedBefore)
        f.call('PinchFaceDataUp', different)
        f.call('PinchFaceDataUp', { avatars: [{ avatar_type: 'head', avatar_url: 'project-3/playerdata/eyes.png' }] })
        f.call('PinchFaceDataUp', equal)
        assert.deepEqual(f.state().appearanceSaveProgress, fact)
        assert.equal(achievementPoints(f.tables, f.state()), points + row.achPoint)
        assert.equal(achievementLedger(f.state()).entries[row.id].claimed, true)
        const saved = structuredClone(achievementLedger(f.state()).entries[row.id])
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(f.state().appearanceSaveProgress, fact)
        assert.deepEqual(achievementLedger(f.state()).entries[row.id], saved)
    } finally {
        f.protocol.encode = originalEncode
        f.store.close()
    }
})
