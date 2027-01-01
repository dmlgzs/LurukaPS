import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { chatShieldFixture } from './chat-shield-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { grantPlayerCardItem } from '../src/player-card-items.js'
import { publicProfile } from '../src/public-profile.js'
import { achievementPoints } from '../src/achievements.js'
import { modelCommand } from './pet-model-fixture.js'
const fixture = (name, file) => chatShieldFixture('player-card-' + name, file)
const stand = (f, who = f.a) => f.state(who).player.basic_info.stand_plates

test('5100 reports owned special pets per instance, including both effects of mixed appearances', (t) => {
    const f = fixture('special-counts')
    t.after(() => f.store.close())
    const counts = () => {
        const id = f.protocol.byName.get('CSProtoPlayerInfo').id
        const row = f.reply(f.call(f.b, 'PlayerInfo', { types: [15], player_ids: [f.a.id] }), id).player_infos[0]
            .stand_plates
        return [row.colorful_pet_count, row.flash_pet_count, row.color_pet_count]
    }
    const give = (special, n) => f.call(f.a, 'GMCommand', modelCommand('give', [5, 500023, n, special]))
    const prior = stand(f).pet_count
    give(3, 2)
    assert.deepEqual(counts(), [0, 2, 2])
    give(5, 1)
    assert.deepEqual(counts(), [1, 3, 2])
    assert.equal(stand(f).pet_count, prior + 1)
    f.call(f.a, 'ChangeStandPlates', {
        colorful_pet_count: 999,
        flash_pet_count: 999,
        color_pet_count: 999,
        profile: 10101,
    })
    assert.deepEqual(counts(), [1, 3, 2])
    f.game.dispatchAdminEdit(f.a, ({ state }) => {
        state.pets = state.pets.map((pet) => ({ ...pet, special: 0, color: 0, colorful: 0 }))
        state.petRevision++
    })
    assert.deepEqual(counts(), [0, 0, 0])
    assert.equal(stand(f).pet_count, prior + 1)
})

test('public card counts follow real gains and achievement completion without trusting 6141 or counting duplicate pets', (t) => {
    const f = fixture('stats')
    t.after(() => f.store.close())
    const view = () =>
        f.reply(f.call(f.b, 'PlayerInfo', { player_ids: [f.a.id] }), f.protocol.byName.get('CSProtoPlayerInfo').id)
            .player_infos[0].stand_plates
    const start = view()
    const give = (type, id) => f.call(f.a, 'GMCommand', modelCommand('give', [type, id, 1]))
    give(1, 101010)
    assert.equal(view().hero_count, start.hero_count + 1)
    give(5, 500399)
    give(5, 500399)
    assert.equal(view().pet_count, start.pet_count + 1)
    const before = view()
    const packets = f.call(f.a, 'ClientBehaviourRecord', { key: 15080, args: [10] })
    const after = view()
    assert.ok(after.achievement_point > before.achievement_point)
    assert.equal(after.achievement_point, achievementPoints(f.tables, f.state(f.a)))
    const update = packets
        .filter((p) => p.id === 5008)
        .map((p) => f.protocol.decode(f.protocol.byId.get(5008).rsp, p.payload))
        .find((d) => d.basic_info?.stand_plates)
    assert.deepEqual(update.basic_info.stand_plates, after)
    f.call(f.a, 'ChangeStandPlates', { achievement_point: 999, hero_count: 999, pet_count: 999, profile: 10101 })
    assert.deepEqual(view(), after)
})

test('fresh accounts initialize table defaults in basic info and the standee bag', () => {
    const f = fixture('fresh')
    try {
        const packets = f.call({}, 'EnterGame', { open_id: 'player-card-fresh-extra' })
        const basic = f.protocol.decode(f.protocol.byId.get(5001).rsp, packets.find((p) => p.id === 5001).payload).data
            .basic_info
        assert.deepEqual(basic.stand_plates, {
            backboard: 20201,
            baseboard: 20101,
            pet_accessory: 20401,
            role: { config: 20305, url: '' },
            profile: 10101,
            profile_frame: 10201,
            hero_count: 1,
            pet_count: 0,
            achievement_point: 0,
        })
        assert.deepEqual(stand(f), basic.stand_plates)
    } finally {
        f.store.close()
    }
})

test('login repairs missing standee slots without replacing an existing selection', () => {
    const f = fixture('migration')
    try {
        f.store.transact(f.a.id, 0, (state) => {
            state.player.basic_info.stand_plates = { profile: 10114, role: { config: 20301, url: 'saved-key' } }
        })
        const packets = f.call({}, 'EnterGame', { open_id: 'shield-player-card-migration-a' })
        const basic = f.protocol.decode(f.protocol.byId.get(5001).rsp, packets.find((p) => p.id === 5001).payload).data
            .basic_info
        assert.deepEqual(basic.stand_plates, {
            backboard: 20201,
            baseboard: 20101,
            pet_accessory: 20401,
            role: { config: 20301, url: 'saved-key' },
            profile: 10114,
            profile_frame: 10201,
            hero_count: 1,
            pet_count: 0,
            achievement_point: 0,
        })
    } finally {
        f.store.close()
    }
})

test('6141 accepts table defaults, publishes sync before null ACK, and preserves omitted slots/counts', () => {
    const f = fixture('partial')
    try {
        f.store.transact(f.a.id, 0, (s) => {
            s.player.basic_info.stand_plates = { achievement_point: 9, hero_count: 2, pet_count: 3 }
        })
        const packets = f.call(f.a, 'ChangeStandPlates', {
            backboard: 20201,
            baseboard: 20101,
            pet_accessory: 20401,
            role: { config: 20305, url: '' },
        })
        const syncId = f.protocol.byName.get('CSProtoSyncPlayerData').id
        const replyId = f.protocol.byName.get('CSProtoChangeStandPlates').id
        const syncIndex = packets.findIndex((p) => p.id === syncId)
        const replyIndex = packets.findIndex((p) => p.id === replyId)
        assert(syncIndex >= 0, 'Actual player-data synchronization must exist')
        assert(replyIndex >= 0, 'Actual ChangeStandPlates acknowledgement must exist')
        assert(syncIndex < replyIndex, 'Player-data synchronization must precede acknowledgement')
        const changed = f.protocol.decode(f.protocol.byId.get(syncId).rsp, packets[syncIndex].payload)
        assert.equal(changed.basic_info.stand_plates.baseboard, 20101)
        assert.equal(changed.basic_info.stand_plates.role.config, 20305)
        assert.deepEqual(f.protocol.decode('ProtoNullRsp', packets[replyIndex].payload), {})
        f.call(f.a, 'ChangeStandPlates', {
            profile: 10101,
            profile_frame: 10201,
            achievement_point: 999,
            hero_count: 999,
            pet_count: 999,
        })
        assert.deepEqual(stand(f), {
            achievement_point: 9,
            hero_count: 2,
            pet_count: 3,
            backboard: 20201,
            baseboard: 20101,
            pet_accessory: 20401,
            role: { config: 20305, url: '' },
            profile: 10101,
            profile_frame: 10201,
        })
        assert.deepEqual(publicProfile(f.state(f.a).player.basic_info).stand_plates, stand(f))
        assert.deepEqual(stand(f, f.b), {
            achievement_point: 0,
            hero_count: 1,
            pet_count: 0,
            backboard: 20201,
            baseboard: 20101,
            pet_accessory: 20401,
            role: { config: 20305, url: '' },
            profile: 10101,
            profile_frame: 10201,
        })
    } finally {
        f.store.close()
    }
})
test('6141 checks category and ownership with actual localized error codes, transaction rollback is atomic', () => {
    const f = fixture('errors')
    try {
        const rows = f.tables.get('playercard_dress')
        for (const [field, type, missing, unowned] of [
            ['backboard', 202, ErrorCode.CardDressConfNoStandPlates, ErrorCode.CardDressBackBoardNone],
            ['baseboard', 201, ErrorCode.CardDressConfNoBackBoard, ErrorCode.CardDressBaseBoardNone],
            ['pet_accessory', 204, ErrorCode.CardDressConfNoBaseBoard, ErrorCode.CardDressPetAccessoryNone],
            ['role', 203, ErrorCode.CardDressConfNoPetAccessory, ErrorCode.CardDressStandPlatesNone],
            ['profile', 101, ErrorCode.CardDressConfNoProfile, ErrorCode.CardDressProfileNone],
            ['profile_frame', 102, ErrorCode.CardDressConfNoProFrame, ErrorCode.CardDressProFrameNone],
        ]) {
            const payload = (id) => (field === 'role' ? { role: { config: id, url: '' } } : { [field]: id })
            const before = f.state(f.a)
            assert.throws(
                () => f.call(f.a, 'ChangeStandPlates', payload(999999)),
                (e) => e.code === missing,
            )
            assert.throws(
                () => f.call(f.a, 'ChangeStandPlates', payload(type === 101 ? 10201 : 10101)),
                (e) => e.code === missing,
            )
            const locked = rows.find((r) => r.type === type && r.defaultComponent !== 1)
            if (locked)
                assert.throws(
                    () => f.call(f.a, 'ChangeStandPlates', payload(locked.id)),
                    (e) => e.code === unowned,
                )
            assert.deepEqual(f.state(f.a), before)
        }
        const available = rows.find((r) => r.type === 101 && r.defaultComponent !== 1)
        f.store.transact(f.a.id, 0, (s) => grantPlayerCardItem(f.tables, s, available.id))
        f.call(f.a, 'ChangeStandPlates', { profile: available.id })
        assert.equal(stand(f).profile, available.id)
    } finally {
        f.store.close()
    }
})
test('6141 cannot replace role image URL or change another account, codec failure rolls back', () => {
    const f = fixture('codec')
    const encode = f.protocol.encode
    try {
        const before = f.state(f.a),
            other = f.state(f.b)
        assert.throws(
            () =>
                f.call(f.a, 'ChangeStandPlates', { role: { config: 20305, url: 'https://example.invalid/fake.png' } }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        for (const failure of [f.protocol.byName.get('CSProtoSyncPlayerData').rsp, 'cs.ProtoNullRsp']) {
            f.protocol.encode = function (name, ...args) {
                if (name === failure) throw Error('card wire failed: ' + failure)
                return encode.call(this, name, ...args)
            }
            assert.throws(() => f.call(f.a, 'ChangeStandPlates', { profile: 10101 }), /card wire failed/)
            assert.deepEqual(f.state(f.a), before)
            assert.deepEqual(f.state(f.b), other)
        }
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
test('6141 card selection persists in SQLite and actual login reply after reopen', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-player-card-'))
    let f
    try {
        const file = path.join(dir, 'state.sqlite')
        f = fixture('reopen', file)
        f.call(f.a, 'ChangeStandPlates', { profile: 10101, profile_frame: 10201, role: { config: 20305, url: '' } })
        const before = stand(f)
        f.store.close()
        f = fixture('reopen', file)
        assert.deepEqual(stand(f), before)
        const packets = f.call({}, 'EnterGame', { open_id: 'shield-player-card-reopen-a' })
        const basic = f.protocol.decode(f.protocol.byId.get(5001).rsp, packets.find((p) => p.id === 5001).payload).data
            .basic_info
        assert.deepEqual(basic.stand_plates, before)
    } finally {
        f?.store.close()
        assert.equal(path.dirname(dir), os.tmpdir())
        assert(path.basename(dir).startsWith('lurukaps-player-card-'))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('6141 first partial avatar change initializes all table defaults without clobbering statistics', () => {
    const f = fixture('first-avatar')
    try {
        f.call(f.a, 'ChangeStandPlates', { profile: 10101 })
        const rows = f.tables.get('playercard_dress')
        for (const [field, type] of Object.entries({
            profile: 101,
            profile_frame: 102,
            baseboard: 201,
            backboard: 202,
            role: 203,
            pet_accessory: 204,
        })) {
            const row = rows.find((r) => r.type === type && r.defaultComponent === 1)
            assert.equal(field === 'role' ? stand(f).role.config : stand(f)[field], row.id)
        }
        const before = stand(f)
        f.call(f.a, 'ChangeStandPlates', {})
        assert.deepEqual(stand(f), before)
        f.tables.cache.set(
            'playercard_dress',
            rows.filter((r) => r.type !== 204),
        )
        f.store.transact(f.a.id, 0, (s) => {
            delete s.player.basic_info.stand_plates.pet_accessory
        })
        const saved = f.state(f.a)
        assert.throws(
            () => f.call(f.a, 'ChangeStandPlates', { profile: 10101 }),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(f.state(f.a), saved)
    } finally {
        f.store.close()
    }
})
