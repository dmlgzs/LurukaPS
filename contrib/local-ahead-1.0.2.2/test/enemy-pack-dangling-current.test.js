import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { enemyDefinition } from '../src/enemy-state.js'

// 客户端 1.0.2.2 原始导出里 enemy_pack.enemyId 有 56 个 id 不在 enemy.id
// （enemy.id 序列空洞），其中 310041 被 world_enemy_group 3190 真实引用，
// worldmap_942 的对象 500519 指向该组。服务端必须安全：enemy-state 解析不到
// enemy 行时返回 null（不是抛错），调用方按空定义跳过。
const config = configuration(),
    tables = new Tables(config.tables)
const uid = (object, slot = 0) => ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(object)).toString()
const state = () => ({ world: { map_id: 942 }, combat: {} })

test('dangling enemy_pack.enemyId resolves to no definition instead of throwing', () => {
    assert.equal(tables.find('enemy_pack', 310041)?.enemyId, 310041)
    assert.equal(tables.find('enemy', 310041), undefined)
    assert.equal(enemyDefinition(tables, state(), uid(500519)), null)
})

test('the same spawn path still resolves a valid pack', () => {
    const definition = enemyDefinition(tables, state(), uid(500021))
    assert.equal(definition?.pack_id, 300071)
    assert.ok(definition.max_hp > 0)
})

test('hero-typed packs target hero.id, not enemy.id', () => {
    assert.ok(tables.find('hero', 102001))
    assert.equal(tables.find('enemy', 102001), undefined)
    // 70005601 是客户端错标：specialCreateType=1（Hero）但 enemyId 是 enemy.id。
    assert.equal(tables.find('enemy_pack', 70005601)?.specialCreateType, 1)
    assert.equal(tables.find('hero', 700056), undefined)
    assert.ok(tables.find('enemy', 700056))
})
