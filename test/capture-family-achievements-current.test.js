import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { captureTalentSnapshot, captureTalentFacts } from '../src/capture-talent-progress.js'
import { permanentPetGuid } from '../src/pet-guid.js'
import { achievementLedger, achievementPoints, achievementCatalogue } from '../src/achievements.js'
import { captureFamilyValue } from '../src/capture-family-progress.js'
import { petData } from '../src/pets.js'

test('actual current catch completes same-family50 once from committed capture GUIDs and keeps history after release and cold login', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-capture-family-')), 'private.sqlite'),
        name = 'capture-family-current',
        objectId = 4500137,
        uuid = ((3n << 56n) | BigInt(objectId)).toString()
    let f = petModelFixture(name, file)
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, 1000001, 3]))
        const row = f.tables.find('worldmap_100', objectId),
            group = f.state().player.group_mgrs.find((r) => r.type === 1),
            hero = group.groups.find((r) => r.id === group.cur_group).control,
            xyz = row.position.split('|').map((v) => Math.round(Number(v) * 100)),
            decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload)
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [uuid] })
        const previews = f.call('GetCatchPetInfo', { tar_id: [uuid], day_weather: 1, reason: 1, pet_len_id: 7 }),
            preview = decode(previews.find((p) => p.id === f.protocol.byName.get('CSProtoSyncCatchPetInfo').id))
                .pets[0],
            petId = 500134,
            profile = captureTalentSnapshot(f.tables, { config_id: petId, comprehension: preview.comprehension }),
            family = f.tables.get('pet_rank').find((r) => r.petId === petId).petGroup,
            achievement = f.tables.get('achievement').find((r) => r.finishCondition === '15043#0#50'),
            larger = f.tables.get('achievement').filter((r) => /^15043#0#(100|200)$/.test(r.finishCondition))
        assert(family > 0 && ![12, 137].includes(family))
        // Trusted prior successful-capture checkpoint, not49 gameplay replays.
        // Every archived identity is distinct; the live bag is deliberately empty
        // of these pets. Current full snapshots are derived from the real preview.
        f.store.transact(f.session.id, 0, (state) => {
            state.captureTalentProgress = {
                version: 1,
                revision: 49,
                captures: Object.fromEntries(
                    Array.from({ length: 49 }, (_, index) => {
                        const guid = permanentPetGuid(state.player.basic_info.id, 10000 + index)
                        return [
                            guid,
                            {
                                pet_guid: guid,
                                pet_id: petId,
                                target_id: uuid,
                                map_id: 100,
                                captured_at: 1799990000 - index * 86400,
                                capture_scope: null,
                                ...structuredClone(profile),
                            },
                        ]
                    }),
                ),
            }
        })
        f.call('GMCommand', modelCommand('give', [5, petId, 1]))
        const value = () => achievementLedger(f.state()).entries[achievement.id]?.value ?? 0
        assert.equal(value(), 49, 'owned reward/GM instances are not successful catches')
        assert.equal(captureTalentFacts(f.state()).revision, 49)
        const card = f.call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '70001' }),
            key = decode(card.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPetCard').id)).catch_key,
            request = { tar_id: uuid, item_id: 1000001, catch_key: key, day_weather: 1 },
            before = f.state(),
            disk = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            originalEncode = f.protocol.encode,
            response = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === response) throw Error('capture-family-achievement-codec')
                return originalEncode.call(this, type, ...args)
            }
            assert.throws(() => f.call('CatchPet', request), /capture-family-achievement-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                disk,
            )
        } finally {
            f.protocol.encode = originalEncode
        }
        const packets = f.call('CatchPet', request),
            result = decode(packets.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id)),
            syncIndex = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert.equal(result.success, true)
        assert.equal(captureTalentFacts(f.state()).revision, 50)
        assert.equal(captureTalentFacts(f.state()).captures[result.guid].family_id, family)
        assert.equal(value(), 50)
        assert(achievementLedger(f.state()).entries[achievement.id].finishTime > 0)
        assert(
            syncIndex >= 0 &&
                syncIndex < packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id),
        )
        assert.deepEqual(
            f.protocol.decode(response, packets[syncIndex].payload).achievements.find((a) => a.id === achievement.id)
                .count,
            [50],
        )
        for (const row of larger) {
            assert.equal(achievementLedger(f.state()).entries[row.id].value, 50)
            assert.equal(achievementLedger(f.state()).entries[row.id].finishTime, 0)
        }
        assert(
            f.tables
                .get('achievement')
                .filter((r) => r.finishCondition.startsWith('15043#'))
                .every((r) => achievementCatalogue(f.tables).rules.get(r.id).supported),
        )
        const history = structuredClone(f.state().captureTalentProgress),
            points = achievementPoints(f.tables, f.state())
        f.call('CatchPet', request)
        assert.deepEqual(f.state().captureTalentProgress, history)
        assert.equal(achievementPoints(f.tables, f.state()), points)
        f.call('AchievementReward', { u32: achievement.id })
        f.call('AchievementReward', { u32: achievement.id })
        const saved = structuredClone(achievementLedger(f.state()).entries[achievement.id])
        const comparison = structuredClone(f.state()),
            originalComparison = structuredClone(comparison),
            profiles = new Map(),
            past = (config, index) => {
                const guid = permanentPetGuid(comparison.player.basic_info.id, 50000 + index)
                if (!profiles.has(config))
                    profiles.set(
                        config,
                        captureTalentSnapshot(
                            f.tables,
                            petData(f.tables, config, guid, {}, 1001, (min, max) => (max === undefined ? 0 : min)),
                        ),
                    )
                return [
                    guid,
                    {
                        pet_guid: guid,
                        pet_id: config,
                        target_id: uuid,
                        map_id: 100,
                        captured_at: 1799990000 - index,
                        capture_scope: null,
                        ...structuredClone(profiles.get(config)),
                    },
                ]
            }
        // Read-only archived-source boundary: two actual evolution families,
        // both forms, and the separately declared story chicken family99012.
        comparison.captureTalentProgress = {
            version: 1,
            revision: 61,
            captures: Object.fromEntries([
                ...Array.from({ length: 30 }, (_, i) => past(i % 2 ? 500024 : 500023, i)),
                ...Array.from({ length: 30 }, (_, i) => past(i % 2 ? 500187 : 500186, i + 30)),
                past(500297, 60),
            ]),
        }
        assert.equal(captureFamilyValue(f.tables, comparison, [15043, 12, 30]), 30)
        assert.equal(captureFamilyValue(f.tables, comparison, [15043, 137, 30]), 30)
        assert.equal(
            captureFamilyValue(f.tables, comparison, [15043, 0, 50]),
            30,
            'two families do not add toward same-kind50',
        )
        assert.equal(
            captureFamilyValue(f.tables, comparison, [15043, 99012, 1]),
            1,
            'same-name story forms do not alias family12',
        )
        const [, extra] = past(500023, 61),
            foreign = permanentPetGuid(comparison.player.basic_info.id + 1, 50061)
        comparison.captureTalentProgress.captures[foreign] = { ...extra, pet_guid: foreign }
        comparison.captureTalentProgress.revision++
        assert.equal(
            captureFamilyValue(f.tables, comparison, [15043, 12, 30]),
            30,
            'foreign captures cannot credit this player',
        )
        const missing = structuredClone(comparison)
        delete missing.captureTalentProgress
        assert.equal(
            captureFamilyValue(f.tables, missing, [15043, 0, 50]),
            0,
            'inventory and target receipts do not manufacture cumulative history',
        )
        assert.deepEqual(f.state(), originalComparison)
        f.call('PetLock', { guid: result.guid, lock_operate: false })
        f.call('DelPet', { pet_list: [result.guid] })
        assert(!f.state().pets.some((p) => p.guid === result.guid))
        assert.deepEqual(f.state().captureTalentProgress, history)
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(f.state().captureTalentProgress, history)
        assert.deepEqual(achievementLedger(f.state()).entries[achievement.id], saved)
        assert.equal(achievementPoints(f.tables, f.state()), points)
    } finally {
        f.store.close()
    }
})
