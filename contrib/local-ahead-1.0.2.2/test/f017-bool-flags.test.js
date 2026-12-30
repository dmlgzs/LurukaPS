import test from 'node:test'
import assert from 'node:assert/strict'
import { boolFlag, isBoolFlag } from '../src/handlers/common.js'
import { ErrorCode } from '../src/error-codes.js'
import { validateClothingStocking } from '../src/appearance.js'
import { cosmeticOwnedCount } from '../src/appearance-rewards.js'
import { grantPetSkin, wearPetSkin } from '../src/pet-skins.js'
import { dormClientRule } from '../src/dorm-client-progress.js'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'

const gameConfig = (e) => e.code === ErrorCode.GameConfig

// F017：客户端 bool 列严格归一。true/false 是本客户端导出的真实值，1/0 是旧
// dump 的兼容别名；其它任何值都必须是配置错误，不能被 truthy 悄悄当成开关。
test('boolFlag maps true/1 to true and false/0 to false', () => {
    for (const value of [true, 1]) assert.equal(boolFlag(value), true, String(value))
    for (const value of [false, 0]) assert.equal(boolFlag(value), false, String(value))
})

test('boolFlag rejects every other shape with GameConfig', () => {
    for (const value of [2, -1, 'x', '1', '', null, undefined, NaN, {}, []])
        assert.throws(() => boolFlag(value), gameConfig, String(value))
})

test('isBoolFlag is the non-throwing predicate for configuration validation', () => {
    for (const value of [true, false, 1, 0]) assert.equal(isBoolFlag(value), true, String(value))
    for (const value of [2, 'x', null, undefined, NaN]) assert.equal(isBoolFlag(value), false, String(value))
})

function clothingTables(stocks) {
    const clothing = { id: 100, typeId: 1, stocks, stockingRecommendIds: '200', clothingAvatarM: 'a' }
    return {
        get: (name) =>
            name === 'clothing_item'
                ? [clothing]
                : name === 'hero_clothing'
                  ? []
                  : name === 'game'
                    ? [{ title: 'CLOTHING_DEFAULT_CONF', value: '1#100' }]
                    : [],
        find: (name, id) => (name === 'clothing_stocking' && id === 200 ? { id: 200 } : undefined),
    }
}

test('clothing_item.stocks bool allows stockings only when true; false and invalid values stay errors', () => {
    const info = { parts: [{ type: 1, id: 100 }] },
        part = { id: 200, stocks: 0 }
    assert.doesNotThrow(() => validateClothingStocking(clothingTables(true), info, part))
    assert.throws(() => validateClothingStocking(clothingTables(false), info, part),
        (e) => e.code === ErrorCode.ClothesTypeIdValid)
    for (const bad of [2, 'x'])
        assert.throws(() => validateClothingStocking(clothingTables(bad), info, part), gameConfig, String(bad))
})

function skinTables(isNormal) {
    const tables = {
        find: (name, id) =>
            name === 'pet_skin' && id === 7
                ? { id: 7, isNormal, kiboId: 1 }
                : name === 'pet' && id === 1
                  ? { id: 1 }
                  : undefined,
        get: () => [],
    }
    return tables
}

test('pet_skin.isNormal bool: normal skin is inherently owned, special skin is not', () => {
    for (const [isNormal, owned] of [[true, 1], [false, 0]]) {
        const state = { petSkins: [] }
        assert.equal(cosmeticOwnedCount(skinTables(isNormal), state, 37, 7), owned, String(isNormal))
    }
    assert.throws(() => cosmeticOwnedCount(skinTables(2), { petSkins: [] }, 37, 7), gameConfig)
})

test('pet_skin.isNormal bool controls grant and wear instead of === 1', () => {
    const normal = { petSkins: [] }
    assert.equal(grantPetSkin(skinTables(true), normal, 7), false)
    assert.deepEqual(normal.petSkins, [])
    const special = { petSkins: [] }
    assert.equal(grantPetSkin(skinTables(false), special, 7), true)
    assert.deepEqual(special.petSkins, [7])
    assert.throws(() => grantPetSkin(skinTables('x'), { petSkins: [] }, 7), gameConfig)

    const wear = (isNormal, petSkins = []) => {
        const pet = { guid: 'p1', config_id: 1, wear_skin_id: 5 },
            pushed = [],
            c = { tables: skinTables(isNormal), state: { pets: [pet], petSkins }, pushBefore: (...a) => pushed.push(a) }
        return { result: wearPetSkin(c, { pet_guid: 'p1', skin_id: 7 }), pet, pushed }
    }
    // 原皮：请求的 skin id 归一为 0（不穿皮肤），仍要同步并回执。
    const normalWear = wear(true)
    assert.equal(normalWear.result.skin_id, 0)
    assert.equal(normalWear.pet.wear_skin_id, 0)
    assert.equal(normalWear.pushed.length, 1)
    // 特殊皮肤：已拥有才允许穿。
    assert.equal(wear(false, [7]).result.skin_id, 7)
    assert.throws(() => wear(false), (e) => e.code === ErrorCode.PetSkinNotActive)
    assert.throws(() => wear(2), gameConfig)
})

function dormTables(canEnterDorm) {
    return {
        find: (name, id) =>
            name === 'common_condition' && id === 15077
                ? { name: 'SleepwearInteraction', type: 1 }
                : name === 'hero' && id === 101010
                  ? { id: 101010 }
                  : undefined,
        get: (name) => (name === 'home_dorm_scene' ? [{ heroId: 101010, canEnterDorm }] : []),
    }
}

test('home_dorm_scene.canEnterDorm bool decides dorm client rule; invalid value throws', () => {
    assert.equal(dormClientRule(dormTables(true), [15077, 101010, 1]), true)
    assert.equal(dormClientRule(dormTables(false), [15077, 101010, 1]), false)
    assert.throws(() => dormClientRule(dormTables(2), [15077, 101010, 1]), gameConfig)
})

test('pet.IsCatch bool: sandbox starter seeds catchable species only', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        state = seedPlayer(tables, 7, 'f017-iscatch', { mode: 'sandbox' })
    // 客户端列是 bool：true 才是可捕捉。修复前 `=== 1` 恒 false，一只都不发。
    assert(state.pets.length > 0)
    assert(state.pets.every((p) => tables.find('pet', p.config_id).IsCatch === true))
    assert(tables.get('pet').some((row) => row.IsCatch === false))
})
