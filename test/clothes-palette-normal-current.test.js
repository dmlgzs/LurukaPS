import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { tables, protocol } from './helpers/obt-appearance-fixture.js'
import { ObtAppearanceConsumer } from './helpers/obt-appearance-consumer.js'
import { appearanceCatalog } from '../src/appearance.js'
import { clothesPresetChannelCount } from '../src/appearance-presets.js'
import { starterProfileMode } from '../src/starter-profile.js'
import { ErrorCode } from '../src/error-codes.js'
import { encodeAppearanceRgb } from './helpers/appearance-colors-current.js'

test('normal owned costume palette saves without wearing, then applies with native stocking data and survives private Store/Game cold reopen', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-clothes-palette-')), 'private.sqlite')
    let store = new Store(file),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        client = new ObtAppearanceConsumer(tables, protocol),
        sequence = 1
    const encode = protocol.encode
    const call = (name, data = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        const packets = game.dispatch(session, {
            id: entry.id,
            seq: sequence++,
            payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
        })
        client.consumePackets(packets)
        return packets
    }
    const state = () => store.load(session.id).state
    const sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
    const palette = (sex, costume) => ({
        sex,
        clothesid: costume,
        present: 1,
        parts: [
            {
                type: 1,
                id: costume,
                colors: Array.from({ length: clothesPresetChannelCount(tables, costume, sex) }, (_, index) => ({
                    index,
                    color_id: encodeAppearanceRgb(0x556677 + index),
                })),
            },
        ],
    })
    try {
        call('EnterGame', { open_id: 'normal-clothes-palette-cold' })
        assert.equal(starterProfileMode(state()), 'normal')
        const before = state(),
            costume = appearanceCatalog(tables).defaults.find((part) => part.type === 1),
            sex = before.player.basic_info.wardrobe.sex,
            request = palette(sex, costume.id),
            key = `${sex}:${costume.id}:1`,
            response = protocol.byName.get('SCProtoPresetClothesInfoSync').rsp,
            originalSql = sql()
        assert(before.unlockedClothes.includes(costume.id))
        protocol.encode = function (name, ...args) {
            if (name === response) throw Error('normal-palette-sync-codec')
            return encode.call(this, name, ...args)
        }
        assert.throws(() => call('PresetClothesInfoReq', request), /normal-palette-sync-codec/)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), originalSql)
        assert.equal(client.palettes.has(key), false)
        protocol.encode = encode
        let cachedAtSave
        client.onAck(9816, (cache) => {
            cachedAtSave = structuredClone(cache.palettes.get(key))
        })
        call('PresetClothesInfoReq', request)
        assert.deepEqual(
            cachedAtSave,
            request.parts[0].colors.map((row) => row.color_id),
        )
        assert.deepEqual(state().player.basic_info.clothes_info, before.player.basic_info.clothes_info)
        assert.deepEqual(state().player.basic_info.wardrobe, before.player.basic_info.wardrobe)
        const saved = structuredClone(state().clothesPresets)
        const locked = [...appearanceCatalog(tables).clothes.values()].find(
            (row) => row.typeId === 1 && !before.unlockedClothes.includes(row.id),
        )
        assert(locked)
        const validState = state(),
            validSql = sql()
        assert.throws(
            () => call('PresetClothesInfoReq', palette(sex, locked.id)),
            (error) => error.code === ErrorCode.ClothesNotUnlocked,
        )
        assert.deepEqual(state(), validState)
        assert.deepEqual(sql(), validSql)
        const stocking = Number(tables.find('clothing_item', costume.id).stockingRecommendIds.split('|')[0])
        assert(tables.find('clothing_stocking', stocking))
        let atWear
        client.onAck(5023, (cache) => {
            atWear = cache.recreate().clothes
        })
        call('PlayerClothesInfoChange', {
            ...request,
            parts: [...request.parts, { type: 99, id: stocking, stocks: 400000 }],
        })
        assert.deepEqual(atWear.parts.find((part) => part.type === 1).colors, request.parts[0].colors)
        assert.equal(atWear.parts.find((part) => part.type === 99).stocks, 400000)
        assert.equal(atWear.present, 1)
        assert.deepEqual(state().clothesPresets, saved)
        assert.deepEqual(state().player.basic_info.wardrobe, before.player.basic_info.wardrobe)
        assert.deepEqual(state().player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(state().unlockedClothes, before.unlockedClothes)
        const worn = structuredClone(state().player.basic_info.clothes_info)
        store.close()
        store = new Store(file)
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
        session = {}
        client = new ObtAppearanceConsumer(tables, protocol)
        call('EnterGame', { open_id: 'normal-clothes-palette-cold' })
        assert.equal(starterProfileMode(state()), 'normal')
        assert.deepEqual(state().clothesPresets, saved)
        assert.deepEqual(state().player.basic_info.clothes_info, worn)
        assert.deepEqual(
            client.palettes.get(key),
            request.parts[0].colors.map((row) => row.color_id),
        )
        assert.deepEqual(client.recreate().clothes, atWear)
        assert.deepEqual(state().unlockedClothes, before.unlockedClothes)
    } finally {
        protocol.encode = encode
        store.close()
    }
})
