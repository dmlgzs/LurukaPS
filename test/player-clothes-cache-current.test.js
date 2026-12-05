import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { appearanceCatalog } from '../src/appearance.js'
import { clothesPresetChannelCount } from '../src/appearance-presets.js'
import { encodeAppearanceRgb } from './helpers/appearance-colors-current.js'

test('5023 accepts the current default costume stocking part and publishes colors before native recreate/capture without changing face presets or assets', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let session = {},
        sequence = 1
    const call = (name, data = {}) => {
        const p = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: p.id,
            seq: sequence++,
            payload: p.req ? protocol.encode(p.req, data) : Buffer.alloc(0),
        })
    }
    const state = () => store.load(session.id).state
    const sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
    const project = (value) => protocol.decode('cs.ClothesInfo', protocol.encode('cs.ClothesInfo', value))
    const encode = protocol.encode
    try {
        call('EnterGame', { open_id: 'current-player-clothes-cache' })
        const before = state(),
            costume = appearanceCatalog(tables).defaults.find((part) => part.type === 1),
            sex = before.player.basic_info.wardrobe.sex,
            count = clothesPresetChannelCount(tables, costume.id, sex),
            stockingId = Number(tables.find('clothing_item', costume.id).stockingRecommendIds.split('|')[0]),
            update = {
                ...structuredClone(before.player.basic_info.clothes_info),
                sex,
                present: 0,
                clothesid: costume.id,
                parts: before.player.basic_info.clothes_info.parts.map((part) =>
                    part.type === 1
                        ? {
                              ...part,
                              colors: Array.from({ length: count }, (_, index) => ({
                                  index,
                                  color_id: encodeAppearanceRgb(0x336699 + index),
                              })),
                          }
                        : structuredClone(part),
                ),
            }
        assert(tables.find('clothing_stocking', stockingId))
        // Current SaveData appends type99 when clothing.stocks=1; its ID
        // belongs to clothing_stocking, not clothing_item. Native default is
        //400000 (AvatarManager06029a17), not normalized float0.4 on the wire.
        update.parts.push({ type: 99, id: stockingId, stocks: 400000 })
        assert(before.unlockedClothes.includes(costume.id))
        const originalSql = sql(),
            response = protocol.byName.get('CSProtoSyncPlayerData').rsp
        protocol.encode = function (name, ...args) {
            if (name === response) throw Error('player-clothes-sync-codec')
            return encode.call(this, name, ...args)
        }
        assert.throws(() => call('PlayerClothesInfoChange', update), /player-clothes-sync-codec/)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), originalSql)
        protocol.encode = encode
        const packets = call('PlayerClothesInfoChange', update)
        let cache = project(before.player.basic_info.clothes_info),
            atCallback
        // Current MyPlayerData06029dab consumes5008; SaveData's callback
        //06015b9e immediately recreates the default actor and starts capture.
        for (const packet of packets) {
            const p = protocol.byId.get(packet.id)
            const data = p.rsp ? protocol.decode(p.rsp, packet.payload) : {}
            if (packet.id === 5008 && data.basic_info?.clothes_info) cache = data.basic_info.clothes_info
            if (packet.id === 5023) atCallback = structuredClone(cache)
        }
        assert.deepEqual(atCallback, project(update), 'native successful callback must see the newly saved clothes')
        assert.deepEqual(project(state().player.basic_info.clothes_info), project(update))
        assert.deepEqual(state().player.basic_info.wardrobe, before.player.basic_info.wardrobe)
        assert.deepEqual(state().wardrobePresets, before.wardrobePresets)
        assert.deepEqual(state().clothesPresets, before.clothesPresets)
        assert.deepEqual(state().player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(state().unlockedClothes, before.unlockedClothes)
        assert.deepEqual(project(JSON.parse(sql().state).player.basic_info.clothes_info), project(update))
        const acceptedState = state(),
            acceptedSql = sql(),
            otherStocking = tables
                .get('clothing_stocking')
                .find(
                    (row) =>
                        !tables
                            .find('clothing_item', costume.id)
                            .stockingRecommendIds.split('|')
                            .map(Number)
                            .includes(row.id),
                )
        assert(otherStocking, 'current table has another costume stocking to reject without fabricating a row')
        const wrongCostume = structuredClone(update)
        wrongCostume.parts.find((part) => part.type === 99).id = otherStocking.id
        assert.throws(
            () => call('PlayerClothesInfoChange', wrongCostume),
            (error) => error.code === ErrorCode.ClothesTypeIdValid,
        )
        assert.deepEqual(state(), acceptedState)
        assert.deepEqual(sql(), acceptedSql)
        const lockedCostume = [...appearanceCatalog(tables).clothes.values()].find(
                (row) => row.typeId === 1 && !before.unlockedClothes.includes(row.id),
            ),
            unowned = structuredClone(update)
        assert(lockedCostume)
        unowned.parts.find((part) => part.type === 1).id = lockedCostume.id
        unowned.parts.find((part) => part.type === 99).id = Number(lockedCostume.stockingRecommendIds.split('|')[0])
        unowned.clothesid = lockedCostume.id
        assert.throws(
            () => call('PlayerClothesInfoChange', unowned),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(state(), acceptedState)
        assert.deepEqual(sql(), acceptedSql)
        session = {}
        call('EnterGame', { open_id: 'current-player-clothes-cache', reconnect: true })
        assert.deepEqual(project(state().player.basic_info.clothes_info), project(update))
    } finally {
        protocol.encode = encode
        store.close()
    }
})
