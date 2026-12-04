import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { journeyModel, journeyValue } from '../src/journey.js'
import { ErrorCode } from '../src/error-codes.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'

test('LOCAL current wild egg pickup delivers before9133, counts only successful awards and rolls back failed delivery', async () => {
    const f = petModelFixture('wild-egg-pickup-current'),
        catalogue = new WorldObjectCatalog(f.tables),
        sources = f.tables
            .get('worldmap_100')
            .filter(
                (row) =>
                    !row.initialCompleteState &&
                    !row.appearCond &&
                    !row.disappearCond &&
                    !row.statusReward &&
                    f.tables.find('world_spawner', row.spawnerId)?.objectType === 31,
            )
            .slice(0, 4)
            .map((row) => catalogue.object(100, row.id)),
        decode = (frame) => f.protocol.decode(f.protocol.byId.get(frame.id).rsp, frame.payload),
        request = (source) => ({
            objs: [
                { obj: { obj_id: source.row.id, complete: true, state_data: {}, pos: source.pos }, pos: source.pos },
            ],
        }),
        move = (source) =>
            f.store.transact(f.session.id, 0, (s) => {
                s.tasks = []
                s.world.map_id = 100
                s.world.pos = source.pos
            }),
        count = () => f.state().wildEggAcquisition?.count ?? 0,
        eggCount = () => f.state().petEggs?.length ?? 0,
        packet = f.game.packet
    try {
        assert.equal(sources.length, 4)
        const achievementIds = [3020006, 3020007, 3020008],
            achievement = (id) => f.state().achievements.entries[id],
            achievementPacket = (frames) =>
                frames.find((frame) => frame.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert(achievementIds.every((id) => achievementCatalogue(f.tables).rules.get(id).supported))
        move(sources[0])
        f.call('ClientBehaviourRecord', { key: 13008, args: [100, 0, 1] })
        assert.equal(count(), 0, 'client action telemetry alone is not an egg award')
        const invalid = request(sources[0])
        invalid.objs[0].interact_id = 1004
        const ready = f.state()
        assert.throws(
            () => f.call('WorldObjInteract', invalid),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), ready)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.pos = { ...sources[0].pos, x: sources[0].pos.x + 100000 }
        })
        const far = f.state()
        assert.throws(
            () => f.call('WorldObjInteract', request(sources[0])),
            (error) => error.code === ErrorCode.InteractDistanceTooFar,
        )
        assert.deepEqual(f.state(), far)
        move(sources[0])
        const preAward = f.state(),
            preAwardSql = f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id)
        let achievementIntercepted = false
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoAchievementSync') {
                achievementIntercepted = true
                throw Error('wild egg achievement encoding')
            }
            return packet.call(this, name, ...args)
        }
        assert.throws(() => f.call('WorldObjInteract', request(sources[0])), /wild egg achievement encoding/)
        assert(achievementIntercepted)
        f.game.packet = packet
        assert.deepEqual(f.state(), preAward)
        assert.deepEqual(
            f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
            preAwardSql,
        )
        const beforeEggs = eggCount(),
            frames = f.call('WorldObjInteract', request(sources[0])),
            ack = frames.find((p) => p.id === 9133),
            rewards = decode(ack).objs[0].rewards.rewards
        assert.equal(rewards.length, 1, 'ordinary type31 pickup must actually award an egg')
        assert.equal(rewards[0].itemtype, 14)
        assert.equal(rewards[0].itemnum, 1)
        assert.equal(eggCount(), beforeEggs + 1)
        const egg = f.state().petEggs.find((e) => String(e.guid) === rewards[0].guid)
        assert.equal(egg.configid, rewards[0].itemid)
        assert(
            f.tables
                .get('pet_egg')
                .some((e) => e.id === egg.configid && e.worldItemId === sources[0].spawner.resourceId),
        )
        const sync = frames.find((p) => p.id === f.protocol.byName.get('CSProtoPetEggInfoSync').id)
        assert(sync && frames.indexOf(sync) < frames.indexOf(ack))
        assert(decode(sync).egg_infos.eggs.some((e) => e.guid === egg.guid && e.configid === egg.configid))
        assert.equal(count(), 1)
        const achievementSync = achievementPacket(frames)
        assert(achievementSync && frames.indexOf(achievementSync) < frames.indexOf(ack))
        const achievementRows = decode(achievementSync).achievements
        for (const id of achievementIds) assert.deepEqual(achievementRows.find((row) => row.id === id).count, [1])
        assert(achievement(achievementIds[0]).finishTime > 0)
        assert.equal(achievement(achievementIds[1]).finishTime, 0)
        const claimed = f.call('AchievementReward', { u32: achievementIds[0] })
        assert(achievementPacket(claimed))
        assert.equal(achievement(achievementIds[0]).claimed, true)
        assert.deepEqual(decode(claimed.at(-1)).rewards, [])
        const untrusted = structuredClone(f.state())
        untrusted.achievements.entries[achievementIds[1]] = { value: 10, finishTime: 0, claimed: false }
        assert.deepEqual(
            achievementSnapshot(f.tables, untrusted, 1800000000).achievements.find(
                (row) => row.id === achievementIds[1],
            ).count,
            [1],
            'uncompleted legacy progress cannot override qualified successful award facts',
        )
        const model = journeyModel(f.tables),
            target = model.byTarget.get(3070310)
        assert.equal(target.supported, true)
        assert.equal(journeyValue(f.tables, f.state(), target), 1)
        const journeySync = frames.find((p) => p.id === f.protocol.byName.get('SCProtoJourneySync').id)
        assert(journeySync, 'successful pickup must immediately publish the journey change')
        assert.equal(
            decode(journeySync).journey_target.find((row) => row.target_id === 3070310).target_progress[0]
                .condition_val,
            1,
        )
        const retry = f.call('WorldObjInteract', request(sources[0]))
        assert.deepEqual(decode(retry.find((p) => p.id === 9133)).objs[0].rewards.rewards, [])
        assert.equal(eggCount(), beforeEggs + 1)
        assert.equal(count(), 1)
        assert.equal(achievement(achievementIds[1]).value, 1)
        f.call('ClientBehaviourRecord', { key: 13008, args: [100, 0, 100] })
        assert.equal(count(), 1)

        move(sources[1])
        const before = f.state(),
            sql = f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id)
        let intercepted = false
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoPetEggInfoSync') {
                intercepted = true
                throw Error('wild egg sync encoding')
            }
            return packet.call(this, name, ...args)
        }
        assert.throws(() => f.call('WorldObjInteract', request(sources[1])), /wild egg sync encoding/)
        assert(intercepted)
        f.game.packet = packet
        assert.deepEqual(f.state(), before)
        assert.deepEqual(
            f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
            sql,
        )
        f.call('WorldObjInteract', request(sources[1]))
        assert.equal(count(), 2)
        assert.equal(achievement(achievementIds[1]).value, 2)
        assert.equal(eggCount(), beforeEggs + 2)

        const savedEggs = f.state().petEggs,
            limit = Number(f.tables.get('game').find((row) => row.title === 'PET_EGG_LIMITS').value)
        move(sources[2])
        f.store.transact(f.session.id, 0, (s) => {
            // Private capacity checkpoint; these are not acquisition events.
            s.petEggs = Array.from({ length: limit }, (_, i) => ({ ...savedEggs[0], guid: i + 1 }))
        })
        const full = f.state()
        assert.throws(() => f.call('WorldObjInteract', request(sources[2])), /egg bag is full/)
        assert.deepEqual(f.state(), full)
        assert.equal(count(), 2)
        f.store.transact(f.session.id, 0, (s) => {
            s.petEggs = savedEggs
            s.worldObjects[`100:${sources[3].row.id}`] = {
                obj_id: sources[3].row.id,
                complete: true,
                claims: { complete: true },
                state_data: {},
            }
        })
        move(sources[3])
        f.call('WorldObjInteract', request(sources[3]))
        assert.equal(count(), 2, 'legacy empty receipts are not backfilled')
        assert.equal(eggCount(), beforeEggs + 2)
        f.store.flushPending()
        const cold = {}
        f.call('EnterGame', { open_id: f.name }, cold)
        const restored = f.store.load(cold.id).state
        assert.equal(restored.wildEggAcquisition.count, 2)
        assert.equal(restored.petEggs.length, beforeEggs + 2)
        assert.equal(restored.achievements.entries[achievementIds[0]].claimed, true)
        assert.equal(restored.achievements.entries[achievementIds[1]].value, 2)

        // Full-path fallback is a table component check, not a fabricated scene.
        const { wildEggCandidatePool } = await import('../src/wild-eggs.js')
        const candidate = f.tables
            .get('world_spawner')
            .find(
                (s) =>
                    s.objectType === 31 &&
                    f.tables.find('world_item', s.resourceId) &&
                    !f.tables.get('pet_egg').some((e) => e.worldItemId === s.resourceId),
            )
        const pool = wildEggCandidatePool(f.tables, candidate)
        assert.equal(pool.basis, 'full-prefab-path')
        assert(pool.candidates.length > 0)
        assert.throws(
            () => wildEggCandidatePool(f.tables, f.tables.find('world_spawner', 551110)),
            /world resource is unavailable/,
        )
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
