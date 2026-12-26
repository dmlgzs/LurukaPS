import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { currentCaptureResult } from '../src/pet-capture-scope.js'
import { petGrade } from '../src/pets.js'
import { petReleaseRewards } from '../src/pet-release.js'
import { noviceCounters } from '../src/novice-counters.js'

test('captured static UUID drains its old batch but a real later world entry admits a fresh actor, preserving card replays and history', () => {
    const f = petModelFixture('captured-world-respawn-current'),
        guid = '216172782119884241',
        cardId = 1000001,
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    let now = 1800000000
    f.game.clock = () => now
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, cardId, 3]))
        const row = f.tables.find('worldmap_100', 6100433),
            group = f.state().player.group_mgrs.find((m) => m.type === 1),
            hero = group.groups.find((g) => g.id === group.cur_group).control
        assert.equal(row.expandId, 5224)
        const move = () => {
            const p = row.position.split('|').map((v) => Math.round(Number(v) * 100))
            f.call('StateUpdate', {
                move_msg: {
                    map_id: 100,
                    move: [{ uuid: hero, info: { pos: { x: p[0], y: p[1], z: p[2] }, angle: 0 } }],
                },
            })
        }
        const admit = () => f.call('TryCreateWorldObj', { objs: [guid] })
        const reserve = (label) => {
            const e = f.protocol.byName.get('CSProtoCatchPetCard')
            return decode(
                f
                    .call('CatchPetCard', { is_create: true, item_id: cardId, client_param: label })
                    .find((p) => p.id === e.id),
            ).catch_key
        }
        const capture = (key) => {
            const e = f.protocol.byName.get('CSProtoCatchPet')
            return decode(
                f.call('CatchPet', { tar_id: guid, item_id: cardId, catch_key: key }).find((p) => p.id === e.id),
            )
        }
        move()
        admit()
        const query = () => {
            const e = f.protocol.byName.get('CSProtoSyncCatchPetInfo')
            return decode(
                f
                    .call('GetCatchPetInfo', { tar_id: [guid], day_weather: 1, reason: 1, pet_len_id: 7 })
                    .find((p) => p.id === e.id),
            ).pets[0]
        }
        const level = enemyDefinition(f.tables, f.state(), guid).level,
            preview = query()
        assert.equal(level, 13)
        assert.deepEqual(query(), preview)
        const firstKey = reserve('1'),
            first = capture(firstKey),
            epoch = f.state().combat.runtimeEpoch
        const owned = f.state().pets.find((pet) => pet.guid === first.guid)
        assert.equal(owned.lv, level)
        assert.equal(owned.base_lv, level)
        assert.equal(owned.grade, petGrade(f.tables, owned))
        assert.equal(owned.grade, preview.grade)
        assert.equal(petReleaseRewards(f.tables, owned).bonusEligible, true)
        assert.equal(f.state().petCaptureResults[guid].capture_scope.runtime_epoch, epoch)
        const oldBatch = admit()
        assert.deepEqual(decode(oldBatch.find((p) => p.id === 11234)).objs, [])
        assert(!oldBatch.some((p) => p.id === 11063))
        assert.equal(capture(firstKey).guid, first.guid)
        assert.equal(f.state().pets.length, 1)
        // Exact old writer shape from the reported account: no generation or
        // per-card result GUID. Only a later admitted runtime can supersede it.
        f.store.transact(f.session.id, 0, (s) => {
            delete s.petCaptureResults[guid].capture_scope
            delete s.petCatchCards[firstKey].result_guid
        })
        assert(currentCaptureResult(f.state(), guid))
        now += 601
        f.call('EnterWorldMap', { map_id: 200, point_id: 20001 })
        f.call('MapLoadFinish')
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        move()
        assert(f.state().combat.runtimeEpoch > epoch)
        assert.equal(currentCaptureResult(f.state(), guid), null)
        f.store.transact(f.session.id, 0, (s) => {
            // Older login code reapplied lifetime capture tombstones into a
            // later runtime. Repair that exact stale cache, not real new deaths.
            s.combat.entities[guid] = { uuid: guid, hp: 0, alive_state: 1, captured: true }
        })
        const beforeAdmission = f.state(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'SCProtoObjAppearNtf') throw Error('respawn-appearance-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(admit, /respawn-appearance-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), beforeAdmission)
        const fresh = admit(),
            life = fresh
                .filter((p) => p.id === 10009)
                .flatMap((p) => decode(p).infos)
                .find((r) => r.uuid === guid)
        assert(life.hp > 1 && life.alive_state === 0)
        assert(fresh.findIndex((p) => p.id === 10009) < fresh.findIndex((p) => p.id === 11063))
        assert(fresh.some((p) => p.id === 11063))
        f.call('ObjHatredIncSync', {
            inc: true,
            info: { id: guid, target_obj_ids: [hero], player_obj_ids: [f.session.id] },
        })
        assert(f.state().combat.hatred.objects[guid].target_obj_ids.includes(hero))
        f.call('BattleInfoReduce', {
            base_time: String(now * 1000 + 1),
            uint64_dic: [hero, guid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1 } }],
        })
        assert.equal(f.state().combat.entities[guid].hp, enemyDefinition(f.tables, f.state(), guid).max_hp - 1)
        const previewLabor = () => {
            f.call('GetCatchPetInfo', { tar_id: [guid], day_weather: 1, reason: 1, pet_len_id: 7 })
            return f.state().petCatchPreviews[guid].profile.labor_infos
        }
        const labor = previewLabor()
        assert(labor.length > 0)
        assert.deepEqual(previewLabor(), labor)
        const secondKey = reserve('2'),
            second = capture(secondKey)
        assert.deepEqual(f.state().pets.find((pet) => pet.guid === second.guid).labor_infos, labor)
        assert.notEqual(second.guid, first.guid)
        assert.equal(f.state().pets.length, 2)
        assert.equal(Object.values(f.state().petCaptureResults).length, 2)
        assert.equal(noviceCounters(f.state()).captures, 2)
        assert.equal(capture(firstKey).guid, first.guid, 'late old-card replay cannot return the new specimen')
        assert.equal(capture(secondKey).guid, second.guid)
        assert.equal(f.state().pets.length, 2)
        f.call('EnterGame', { open_id: f.name }, {})
        assert(currentCaptureResult(f.state(), guid))
        assert.equal(f.state().pets.length, 2)
        assert.equal(f.state().combat.entities['history:' + first.guid], undefined)
    } finally {
        f.store.close()
    }
})
