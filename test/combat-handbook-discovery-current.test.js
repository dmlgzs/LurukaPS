import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

const decode = (f, packets, id) =>
    packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
test('battle discovery matches the wild survey, rolls back a failed notice and preserves ownership on relogin', (t) => {
    const f = petModelFixture('battle-discovery-wild')
    t.after(() => f.store.close())
    const enemy = String((3n << 56n) | 6101299n)
    f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.call('MapLoadFinish')
    f.store.transact(f.session.id, 0, (s) => {
        s.world.pos = new WorldObjectCatalog(f.tables).object(100, 6101299).pos
    })
    f.call('TryCreateWorldObj', { objs: [enemy] })
    const encounter = () =>
        f.call('ObjHatredIncSync', { inc: true, info: { id: enemy, player_obj_ids: [f.session.id] } })
    const before = structuredClone(f.state())
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(11020).rsp) throw Error('survey-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(encounter, /survey-codec/)
        assert.deepEqual(f.state(), before)
    } finally {
        f.protocol.encode = encode
    }
    const packets = encounter()
    const row = decode(f, packets, 11020)[0].infos[0]
    assert.deepEqual(
        [row.pet_id, row.had, row.lv, row.source, row.survey_count, row.obtain_count],
        [500573, false, 1, 5, 0, 0],
    )
    assert.deepEqual(
        row.tasks.map((t) => t.task_id),
        [3025, 3030, 3037],
    )
    assert.equal(
        decode(f, packets, 5008).find((r) => r.basic_info?.stand_plates).basic_info.stand_plates.pet_count,
        before.player.basic_info.stand_plates.pet_count + 1,
    )
    assert.deepEqual(f.state().recordPets, before.recordPets)
    assert.deepEqual(f.state().pets, before.pets)
    assert.equal(decode(f, encounter(), 11020).length, 0)
    const login = f.call('EnterGame', { open_id: 'battle-discovery-wild' }, {})
    assert.equal(decode(f, login, 11020)[0].infos.find((x) => x.pet_id === 500573).had, false)
})
test('battle discovery in solo material dungeon records live mapped enemies once on player-side hatred', (t) => {
    const f = materialServerFixture('battle-discovery-dungeon')
    t.after(() => f.close())
    f.begin(30101)
    f.advance()
    const enemies = f.living(5)
    assert(enemies.length >= 2)
    const before = structuredClone(f.state())
    const call = () =>
        f.call('PlayerHatredIncSync', {
            inc: true,
            info: { id: String(before.player.basic_info.id), target_obj_ids: enemies.map((r) => r.uuid) },
        })
    const packets = call()
    const rows = decode(f, packets, 11020).flatMap((r) => r.infos)
    assert.deepEqual(
        rows.map((r) => r.pet_id),
        [500157, 500158],
    )
    assert(rows.every((row) => row.had === false && row.source === 5 && row.obtain_count === 0))
    assert.deepEqual(f.state().recordPets, before.recordPets)
    assert.equal(decode(f, call(), 11020).length, 0)
    assert.equal(f.run().battle_complete, before.entrust.run.battle_complete)
})
