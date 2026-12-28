import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { assertDungeonCooldownReset } from './dungeon-entry-cooldown-assertions.js'

test('official cult load9596 leaves wave0; only9509 starts after the opening and replay never restarts a wave', () => {
    const f = permanentFixture('cult-start-ack-current')
    let nowMs = 1800000000000
    f.game.clock = () => Math.floor(nowMs / 1000)
    f.game.arenaClockMs = () => nowMs
    const snapshot = () => ({
        state: structuredClone(f.state()),
        pending: structuredClone([...f.store.pending]),
        sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
    })
    try {
        f.unlock()
        f.start()
        f.atTrial(1)
        const entered = f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 }),
            roster = f.state().cultTrial
        const entryVitals = entered
            .filter((p) => p.id === 10009)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(10009).rsp, p.payload).infos)
        assert(roster.heroes.every((hero) => entryVitals.some((row) => row.uuid === hero.guid && row.reason === 4)))
        const entryActors = [...roster.heroes, ...roster.pets].map((actor) => actor.guid)
        assertDungeonCooldownReset(f.protocol, entered, entryActors, f.tables, 'CSProtoEnterCultTrial')
        const beforeLoad = snapshot()
        assert.throws(() => f.call('StartDungeonClientOk'), { code: ErrorCode.InvalidLogic })
        assert.deepEqual(snapshot(), beforeLoad)
        const loadPackets = f.call('MultiCampaignPlayerLoaded')
        assert(!loadPackets.some((p) => p.id === 10800), 'graph load is not a fresh challenge')
        const loaded = f.decode(loadPackets, 'CSProtoCampaignInfoSync')
        assert.equal(loaded.real_start_time, 0)
        assert.equal(loaded.waves, 0)
        assert.equal(f.state().cultTrial.current_wave, undefined)
        const loadFinish = f.decode(f.call('MultiCampaignPlayerLoadFinish'), 'CSProtoCampaignInfoSync')
        assert.equal(loadFinish.waves, 0, 'alternate load completion also leaves battle waiting for9509')
        f.call('EndDungeonScene', { result: 4 })
        const failed = f.decode(f.call('StartDungeonClientOk'), 'CSProtoCampaignInfoSync')
        assert.equal(failed.status, 4)
        assert.equal(failed.waves, 0, 'a late start confirmation cannot activate an already failed challenge')
        assert.equal(f.state().cultTrial.real_start_time, undefined)
        const restarted = f.call('ReEnterCultTrial', { activity_id: 60001, trial_id: 101 })
        assertDungeonCooldownReset(
            f.protocol,
            restarted,
            [...f.state().cultTrial.heroes, ...f.state().cultTrial.pets].map((actor) => actor.guid),
            f.tables,
            'CSProtoReEnterCultTrial',
        )
        f.call('MultiCampaignPlayerLoaded')
        const target = Object.values(f.state().combat.entities).find((e) => e.object_id && e.hp > 0),
            pet = f.state().cultTrial.pets[0].guid,
            hp = target.hp
        const members = Object.values(f.state().combat.entities)
                .filter((e) => e.object_id === target.object_id)
                .map((e) => e.uuid),
            root = ((3n << 56n) | BigInt(target.object_id)).toString(),
            generation = f.state().combat.enemyActivations[root].generation
        const preloadPackets = f.call('TryCreateWorldObj', { objs: members }),
            preload = f.decode(preloadPackets, 'CSProtoTryCreateWorldObj')
        assert.equal(preload.objs.length, members.length, 'native pre-start requests receive complete actor leases')
        assert(preload.objs.every((row) => row.is_new))
        assert.equal(f.state().combat.enemyActivations[root].active, false, 'AOI preload cannot start combat')
        assert.equal(f.state().cultTrial.current_wave, undefined)
        assert.equal(f.state().cultTrial.real_start_time, undefined)
        assert(
            f
                .decode(f.call('TryCreateWorldObj', { objs: members }), 'CSProtoTryCreateWorldObj')
                .objs.every((row) => !row.is_new),
        )
        assert.equal(
            f.state().combat.enemyActivations[root].generation,
            generation,
            'preload leases cannot create a new combat life',
        )
        const future = Object.values(f.state().combat.entities).find(
                (e) => e.object_id && e.object_id !== target.object_id,
            ),
            beforeFuture = snapshot()
        assert(future)
        assert.throws(() => f.call('TryCreateWorldObj', { objs: [future.uuid] }), { code: ErrorCode.InvalidTarget })
        assert.deepEqual(snapshot(), beforeFuture, 'future waves cannot acquire a preload lease')
        nowMs += 10000 // The authored opening runs after loading, before9509.
        try {
            f.call('BattleInfoReduce', {
                base_time: String(nowMs),
                uint64_dic: [pet, target.uuid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 1 } }],
            })
        } catch (e) {
            assert(Number.isInteger(e.code))
        }
        assert.equal(f.state().combat.entities[target.uuid].hp, hp, 'pre-start reports cannot damage an inactive wave')
        assert.equal(f.state().cultTrial.real_start_time, undefined)
        assert.equal(f.state().cultTrial.current_wave, undefined)
        f.call('WorldObjInteract', {
            objs: [
                { obj: { obj_id: 3, complete: true, state_data: { step: 0 } }, interact_type: 0, interact_id: 4012 },
            ],
        })
        assert.equal(
            f.state().cultTrial.current_wave,
            undefined,
            'native marker completion precedes the timer start callback',
        )
        const entry = f.protocol.byName.get('CSProtoStartDungeonClientOk'),
            encode = f.protocol.encode,
            before = snapshot()
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === entry.rsp) throw Error('cult-start-ack-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('StartDungeonClientOk'), /cult-start-ack-codec/)
            assert.deepEqual(snapshot(), before)
        } finally {
            f.protocol.encode = encode
        }
        const startedPackets = f.call('StartDungeonClientOk'),
            started = f.decode(startedPackets, 'CSProtoCampaignInfoSync')
        assert(startedPackets.some((p) => p.id === 9509))
        assert.equal(started.real_start_time, Math.floor(nowMs / 1000))
        assert.equal(started.total_elapse_time, '0', 'opening time is not battle elapsed')
        assert.equal(started.waves, 1)
        const startedGeneration = f.state().combat.enemyActivations[root].generation
        assert.equal(f.state().combat.enemyActivations[root].active, true)
        f.call('StartDungeonClientOk')
        assert.equal(
            f.state().combat.enemyActivations[root].generation,
            startedGeneration,
            'repeated start does not create another combat life',
        )
        assert(f.state().worldObjects[f.state().world.map_id + ':' + target.object_id].active)
        for (let attempt = 0; f.state().cultTrial.current_wave === 1 && attempt < 4; attempt++) f.kill()
        assert.equal(f.state().cultTrial.current_wave, 2)
        const advanced = f.state().cultTrial,
            actors = structuredClone(f.state().combat.entities)
        nowMs += 5000
        f.call('MultiCampaignPlayerLoaded')
        const replay = f.decode(f.call('StartDungeonClientOk'), 'CSProtoCampaignInfoSync')
        assert.equal(replay.waves, 2)
        assert.equal(replay.real_start_time, started.real_start_time)
        assert.equal(f.state().cultTrial.completed_waves, advanced.completed_waves)
        assert.deepEqual(
            f.state().combat.entities,
            actors,
            'load/start retry does not reset HP or revive the prior wave',
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = 100
        })
        const outside = snapshot()
        assert.throws(() => f.call('MultiCampaignPlayerLoadFinish'), { code: ErrorCode.NotInCultTrial })
        assert.deepEqual(snapshot(), outside, 'foreign-scene loading cannot mutate the saved trial')
    } finally {
        f.store.close()
    }
})
