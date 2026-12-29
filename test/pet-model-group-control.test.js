import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { indexRoster } from '../src/roster-index.js'
import { requireNormalFormationPetModels } from '../src/pet-model-eligibility.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'

test('5983 waits for the current 11059 and ignores a late completion from another member', (t) => {
    const f = petModelFixture('late-switch-control')
    t.after(() => f.store.close())
    f.store.transact(f.session.id, 0, (state) => fundCurrentCombatActors(f.tables, state))
    const [a, b] = f.state().player.heros_info.heros
    const save = (id, heros) =>
        f.call('QuickChangeGroupInfo', { type: 1, id, infos: heros.map((h) => ({ hero_guid: h?.guid ?? '0' })) })
    const confirm = (uuid) => f.call('SwitchGroupControlEnd', { uuid })
    const ready = () => f.state().world.control_ready
    save(1, [a, b, null])
    confirm(a.guid)
    assert.equal(ready(), a.guid)
    const packets = f.call('SwitchWorldGroupControl', { type: 1, control: b.guid, switch_type: 57 })
    const sync = packets.findIndex(
        (p) =>
            p.id === 5008 &&
            f.protocol
                .decode(f.protocol.byId.get(p.id).rsp, p.payload)
                .group_mgrs.some((m) => m.type === 1 && m.groups.some((g) => g.control === b.guid)),
    )
    assert(sync >= 0 && sync < packets.findIndex((p) => p.id === 5983))
    assert.equal(ready(), undefined)
    assert.throws(() => confirm('0'), { code: ErrorCode.HeroNotInGroup })
    confirm(b.guid)
    confirm(a.guid)
    assert.equal(ready(), b.guid)
    save(2, [a])
    assert.equal(ready(), b.guid)
    f.call('SwitchWorldGroup', { type: 1, group_id: 2 })
    assert.equal(ready(), undefined)
    confirm(a.guid)
    save(2, [b])
    assert.equal(ready(), undefined)
})

test('5983 validates both slot and owner using the published roster without reading the warehouse', () => {
    const tables = new Tables(configuration().tables)
    let reads = 0
    const indexed = (rows) => {
        const value = new Proxy(Object.freeze(rows), {
            get(target, key) {
                if (typeof key === 'string' && /^\d+$/.test(key)) reads++
                return target[key]
            },
        })
        indexRoster({ value, rows: new Map(rows.map((row) => [row.guid, { value: row }])) })
        return value
    }
    const hero = { guid: '21', pet_id: '512' }
    const state = {
        player: { heros_info: { heros: indexed([hero]) } },
        pets: indexed(Array.from({ length: 512 }, (_, i) => ({ guid: String(i + 1), config_id: 500072 }))),
    }
    const slot = { hero_id: '21', pet_id: '512' }
    const validate = () => requireNormalFormationPetModels(tables, state, { heros: [slot] })
    validate()
    assert.equal(reads, 0)
    slot.pet_id = '513'
    assert.throws(validate, { code: ErrorCode.PetNotExist })
    slot.pet_id = '0'
    state.pets = indexed([])
    assert.throws(validate, { code: ErrorCode.PetNotExist })
})

test('5983 never makes an empty formation slot the active hero', () => {
    const f = petModelFixture('empty-group-control')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            const m = state.player.group_mgrs.find((row) => row.type === 1)
            const group = m.groups.find((row) => row.id === m.cur_group)
            group.heros[1] = { hero_id: '0', pet_id: '0' }
        })
        const before = structuredClone(f.state())
        assert.throws(() => f.call('SwitchWorldGroupControl', { type: 1, control: '0', switch_type: 57 }), {
            code: ErrorCode.HeroNotInGroup,
        })
        assert.deepEqual(f.state(), before)
    } finally {
        f.store.close()
    }
})

test('5983 does not switch normal control while the activated team retains an unavailable pet model', () => {
    const f = petModelFixture('pet-model-group-control')
    try {
        f.store.transact(f.session.id, 0, (state) => fundCurrentCombatActors(f.tables, state))
        f.legacyBad()
        // The current client now ships 500638's model. Simulate its absence
        // only on this isolated server, without touching the shared tables.
        const unit = f.tables.find('pet', 500638).unitId
        const missing = Object.create(f.tables)
        missing.get = (name) => (name === 'unit' ? f.tables.get(name).filter((r) => r.id !== unit) : f.tables.get(name))
        f.game.tables = missing
        const heroes = f.state().player.heros_info.heros.slice(0, 2)
        f.store.transact(f.session.id, 0, (state) => {
            state.player.group_mgrs.find((row) => row.type === 1).groups[0].heros[1] = {
                hero_id: heroes[1].guid,
                pet_id: '0',
            }
        })
        const before = f.state()
        assert.throws(
            () => f.call('SwitchWorldGroupControl', { type: 1, control: heroes[1].guid }),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(f.state(), before)
        const detached = f.call('WearPet', { hero_guid: heroes[0].guid, pet_guid: '0' })
        assert(detached.some((p) => p.id === 6011))
        assert.equal(f.state().pets.find((p) => p.guid === '500638').hero_id, '0')
        assert.equal(f.state().player.heros_info.heros[0].pet_id, '0')
        for (const packet of detached) {
            if (packet.id === 6517)
                assert(
                    !f.protocol
                        .decode(f.protocol.byId.get(6517).rsp, packet.payload)
                        .pet_infos.pets.some((p) => p.guid === '500638'),
                )
            if (packet.id === 10006)
                assert(
                    !f.protocol
                        .decode(f.protocol.byId.get(10006).rsp, packet.payload)
                        .heros.some((p) => p.hero_guid === '500638'),
                )
        }
        assert.throws(() => f.call('WearPet', { hero_guid: heroes[0].guid, pet_guid: '500638' }), {
            code: ErrorCode.GameConfig,
        })
        f.call('SwitchWorldGroupControl', { type: 1, control: heroes[1].guid })
        assert.equal(f.state().player.group_mgrs.find((row) => row.type === 1).groups[0].control, heroes[1].guid)
    } finally {
        f.store.close()
    }
})
