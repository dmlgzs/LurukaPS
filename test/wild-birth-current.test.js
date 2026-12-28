import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { wildBirthBatch } from '../src/wild-births.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'

test('wild birth uses actual daily and once weights, real rebirth and separate cross-map daily quotas', () => {
    const tables = new Tables(configuration().tables),
        state = { world: { map_id: 100 } },
        row = tables.find('worldmap_100', 6101566),
        boss = tables.find('worldmap_100', 200585)
    let draws = 0
    const c = {
        state,
        tables,
        now: 1800000000,
        randomInt: (n) => {
            draws++
            return n === 1000000 ? 998000 : 0
        },
    }
    const birth = wildBirthBatch(c)
    assert.equal(birth(row).expand_data.battle_group.special_type, 2)
    const count = draws
    assert.equal(birth(row), undefined)
    assert.equal(draws, count)
    assert.equal(birth(row, {}, true), undefined, '998000 is ordinary in the once column')
    c.randomInt = (n) => n - 1
    const again = wildBirthBatch(c)
    for (let i = 0; i < 3; i++) assert.equal(again(row, {}, true).expand_data.battle_group.special_type, 5)
    assert.equal(again(row, {}, true), undefined)
    for (let i = 0; i < 2; i++) assert.equal(again(boss, {}, true).expand_data.battle_group.special_type, 5)
    assert.equal(again(boss, {}, true), undefined)
    assert.equal(state.wildBirths.normal[5], 3)
    assert.equal(state.wildBirths.boss[5], 2)
    state.world.map_id = 101
    const other = tables.find('worldmap_101', 4500035)
    assert.equal(wildBirthBatch(c)(other), undefined)
    assert.equal(state.wildBirths.maps[101][other.id], state.wildBirths.day)
    state.world.map_id = 100
    c.now = state.wildBirths.day
    const tomorrow = wildBirthBatch(c)
    assert.equal(tomorrow(row), undefined, 'no re-roll across day for a live group')
    assert.equal(tomorrow(row, {}, true).expand_data.battle_group.special_type, 5)
    assert.equal(state.wildBirths.normal[5], 1)
    assert.deepEqual(state.wildBirths.boss, {})
})

test('world entry sends natural special groups in 9103, retaining ordinary and special outcomes on reentry', () => {
    const f = petModelFixture('wild-birth-map')
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        let draws = 0
        f.game.rng = (n, b) => {
            if (n === 1000000) {
                draws++
                return n - 1
            }
            return b === undefined ? 0 : n
        }
        const enter = () => {
            const out = f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
            return out
                .filter((p) => p.id === 9103)
                .map((p) => f.protocol.decode(f.protocol.byId.get(9103).rsp, p.payload))
                .find((x) => x.cmd === 256)
                .map_info.objs.filter(
                    (o) =>
                        o.expand_data?.battle_group?.special_type || o.expand_data?.random_battle_group?.special_type,
                )
                .map((o) => [o.obj_id, o.expand_data.battle_group ?? o.expand_data.random_battle_group])
        }
        const prior = f.state().wildBirths,
            encode = f.protocol.encode
        f.protocol.encode = function (schema, data, ...args) {
            if (schema === f.protocol.byId.get(9103).rsp && data.cmd === 256) throw Error('wild birth rollback')
            return encode.call(this, schema, data, ...args)
        }
        try {
            assert.throws(enter, /wild birth rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state().wildBirths, prior)
        const first = enter(),
            count = draws
        assert.equal(first.length, 5)
        assert(
            first.every(([, g]) => g.special_type === 5 && g.colorful > 0 && g.world_indexes.includes(g.special_index)),
        )
        const saved = f.state().wildBirths
        assert.equal(saved.normal[5], 3)
        assert.equal(saved.boss[5], 2)
        assert.deepEqual(enter(), first)
        assert.equal(draws, count)
        assert.deepEqual(f.state().wildBirths, saved)
    } finally {
        f.store.close()
    }
})
