import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'
import { worldCollectionConfiguration } from '../src/world-collection.js'
import { allocateHomeGuid } from '../src/home-identities.js'
import { grantRewards, parseRewards } from '../src/rewards.js'

test('current regional collection achievement uses distinct repaired working points and one actual final unlock with rollback and relogin', () => {
    const f = petModelFixture('world-collection-restore-current'),
        target = 2040001,
        otherTarget = 2040002,
        domain = new Map(f.tables.get('domain').map((r) => [r.domainId, r.sceneId])),
        worlds = f.tables.get('home_collection_world'),
        selected = worlds.filter((r) => domain.get(r.domainId) === 100),
        other = worlds.find((r) => domain.get(r.domainId) === 101),
        final = selected.at(-1),
        current = () => f.state().achievements.entries[target],
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    let peer = f.session
    const call = (name, data = {}) => f.call(name, data, peer)
    try {
        const rules = achievementCatalogue(f.tables).rules
        assert(rules.get(target).supported)
        assert(rules.get(otherTarget).supported)
        assert.equal(selected.length, 19)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted eligibility and18 already repaired facilities. Only the
            // final repair is executed here, not a preceding story/repair loop.
            s.player.basic_info.lv = 80
            s.taskRecords ??= []
            for (const id of [106009, 400201])
                if (!s.taskRecords.some((r) => r.task_id === id)) s.taskRecords.push({ task_id: id, count: 1 })
            s.home.worldCollections ??= {}
            for (const row of [...selected.slice(0, -1), other]) {
                const config = worldCollectionConfiguration(f.tables, row.id)
                s.home.worldCollections[row.id] = {
                    guid: allocateHomeGuid(s.home),
                    collect_id: row.id,
                    build_id: config.building.id,
                    product_infos: [],
                    start_time: 0,
                    pet_guid: '0',
                    items: [],
                }
            }
            grantRewards(f.tables, s, parseRewards(worldCollectionConfiguration(f.tables, final.id).building.material))
            s.achievements.entries[target] = { value: 19, finishTime: 0, claimed: false }
        })
        call('ShopInfoReq', { shop_id: 1211 })
        assert.equal(current().value, 18)
        assert.equal(current().finishTime, 0)
        assert.equal(f.state().achievements.entries[otherTarget].value, 1, 'scene101 never counts toward scene100')
        const stub = structuredClone(f.state())
        stub.home.worldCollections[final.id] = { collect_id: final.id, build_id: 0 }
        assert.deepEqual(
            achievementSnapshot(f.tables, stub, 1800000000).achievements.find((r) => r.id === target).count,
            [18],
        )
        const before = f.state(),
            sql = disk(),
            syncType = f.protocol.byName.get('CSProtoAchievementSync').rsp,
            request = { collect_id: final.id, source_build: 0 }
        f.protocol.encode = function (type, ...args) {
            if (type === syncType) throw Error('collection-restore-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('CollectBuildCreate', request), /collection-restore-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        const packets = call('CollectBuildCreate', request)
        assert(packets.some((r) => r.id === 6526))
        assert.equal(current().value, 19)
        assert(current().finishTime > 0)
        const terminal = structuredClone(current()),
            repair = structuredClone(f.state().home.worldCollections[final.id]),
            bag = structuredClone(f.state().player.sbag_infos)
        call('CollectBuildCreate', request)
        assert.deepEqual(current(), terminal)
        assert.deepEqual(f.state().home.worldCollections[final.id], repair)
        assert.deepEqual(f.state().player.sbag_infos, bag)
        call('AchievementReward', { u32: target })
        assert.equal(current().claimed, true)
        const claimed = structuredClone(current())
        call('AchievementReward', { u32: target })
        assert.deepEqual(current(), claimed)
        const recovered = structuredClone(f.state())
        recovered.achievements.entries[target] = { value: 19, finishTime: 0, claimed: false }
        assert.equal(
            achievementSnapshot(f.tables, recovered, 1800000000).achievements.find((r) => r.id === target).finish_time,
            '1800000000',
        )
        peer = {}
        call('EnterGame', { open_id: f.name })
        assert.deepEqual(current(), claimed)
        assert.deepEqual(JSON.parse(disk().state).home.worldCollections[final.id], repair)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
