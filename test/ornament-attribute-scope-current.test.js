import test from 'node:test'
import assert from 'node:assert/strict'
import { ornamentFixture } from './helpers/ornament-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { syncBattle, syncEquipmentBattle } from '../src/battle.js'
import { preparePetHandbook } from '../src/pet-handbook.js'

test(
    'equipment attributes retain inherited actors and match full rebuild, with global-source fallback',
    { timeout: 60000 },
    () => {
        const f = ornamentFixture('ornament-attribute-scope', { layoutVersion: 5 })
        try {
            f.store.transact(f.session.id, 0, (s) => {
                grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500093, itemnum: 2 }])
                const hero = s.player.heros_info.heros[0]
                s.pets[0].hero_id = hero.guid
                hero.pet_id = s.pets[0].guid
                s.pets[1].hero_id = '0'
            })
            const item = f.state().ornaments[0]
            f.call('MoveOrnament', { hero_id: f.state().player.heros_info.heros[0].guid, ornament_guid: item.guid })
            const state = structuredClone(f.state()),
                bound = state.pets[0].guid,
                warehouse = state.pets[1].guid,
                run = (fn, saved, before) => {
                    const packets = [],
                        push = (name, data) => packets.push({ name, data })
                    fn({
                        state: saved,
                        tables: f.tables,
                        now: 1800000000,
                        push,
                        pushBefore: push,
                        equipmentAttributeSources: before,
                    })
                    return new Map(
                        packets
                            .filter((p) => p.name === 'CSProtoHeroAttrInfoSync')
                            .flatMap((p) => p.data.heros)
                            .map((h) => [h.hero_guid, h]),
                    )
                },
                sources = (saved) => ({
                    home: saved.homeRevision ?? 0,
                    pet: saved.petRevision ?? 0,
                    vehicle: saved.vehicleRevision ?? 0,
                    map: saved.world.map_id,
                    handbook: saved.petHandbookBonuses,
                })
            preparePetHandbook(f.tables, state)
            const initial = run(syncBattle, state)
            state.ornaments.find((r) => r.guid === item.guid).lv++
            const full = structuredClone(state),
                scoped = structuredClone(state),
                expected = run(syncBattle, full),
                actual = run(syncEquipmentBattle, scoped, sources(scoped))
            assert(actual.has(bound))
            assert(!actual.has(warehouse), 'ownerless warehouse pet is not rebuilt by equipment-only changes')
            for (const [id, row] of actual) initial.set(id, row)
            assert.deepEqual(initial, expected, 'keyed client cache has exactly the full-rebuild attribute values')
            assert.deepEqual(scoped, full, 'vitals and numerical server state retain full-rebuild semantics')
            const global = structuredClone(state),
                before = sources(global)
            global.homeRevision = before.home + 1
            assert(run(syncEquipmentBattle, global, before).has(warehouse), 'global changes preserve full rebuild')
            const unknown = structuredClone(state)
            assert(run(syncEquipmentBattle, unknown).has(warehouse), 'unknown callers preserve full rebuild')
        } finally {
            f.store.close()
        }
    },
)
