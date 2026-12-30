import test from 'node:test'
import assert from 'node:assert/strict'
import { compileCollectionPlans } from '../src/home-collection-plan.js'

// 1.0.1 的导出把 isNeedPet 写成 true/false；旧代码要求 ===1，会在 EnterGame 里抛
// GameConfig(1007)，客户端无限卡加载。两种写法都必须能编译。
const rows = (isNeedPet) => ({
    home_building_homecollection: [
        { id: 1, isNeedPet, groupId: 10, laborType: 1, petSize: '1', planID: '2' },
    ],
    home_building_collectionplan: [{ id: 2, groupId: 10, type: 1, products: '3' }],
    products_collection: [{ id: 3, homeDropId: 4 }],
    home_drop: [{ id: 4 }],
})

test('collection station accepts boolean isNeedPet from the table export', () => {
    const tables = { get: (name) => rows(true)[name] }
    assert.equal(compileCollectionPlans(tables).size, 1)
})

test('collection station accepts numeric isNeedPet', () => {
    const tables = { get: (name) => rows(1)[name] }
    assert.equal(compileCollectionPlans(tables).size, 1)
})
