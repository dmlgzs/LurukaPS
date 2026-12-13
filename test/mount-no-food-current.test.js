import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mountLifecycleFixture, mountProtocol as protocol } from './mount-lifecycle-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { mountNoFoodValue, mountNoFoodDue } from '../src/mount-no-food-progress.js'
import { storedPlayer } from './stored-player-fixture.js'

test('current accepted same-instance empty ride is strictly over10s, interrupts online boundaries and commits once with atomic9900', () => {
    const name = 'mount-no-food-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-hungry-mount-')), 'private.sqlite'),
        f = mountLifecycleFixture(name, file),
        edit = (fn, options) => f.store.transact(f.session.id, 0, fn, options),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        value = () => mountNoFoodValue(f.game.tables, f.state(), [15083, 10]),
        receipt = () => f.state().achievements.entries[4020049],
        encode = protocol.encode,
        relog = () => {
            const session = {}
            const packets = f.call('EnterGame', { open_id: name }, session)
            for (const key of Object.keys(f.session)) delete f.session[key]
            Object.assign(f.session, session)
            return packets
        }
    try {
        const a = f.guid(500026),
            b = f.guid(500820)
        edit((s) => {
            // A legal zero-satiety checkpoint: natural mount drain is not part
            // of this observer and is not fabricated by this test.
            for (const pet of s.pets.filter((p) => [a, b].includes(p.guid))) pet.satiety_val = 0
            grantRewards(f.game.tables, s, [{ itemtype: 3, itemid: 9002901, itemnum: 1 }])
            if (!s.world.points.includes(s.world.point_id)) s.world.points.push(s.world.point_id)
        })
        assert.equal(value(), 0)
        f.mount(a)
        const start = f.state().mountNoFoodRuntime.start
        f.time.now += 6
        f.mount(a)
        assert.equal(f.state().mountNoFoodRuntime.start, start, 'same GUID confirmation does not restart the interval')
        f.time.now += 4
        assert.equal(mountNoFoodDue(f.state(), f.time.now, f.session.token), false)
        f.game.tick(f.session.id, f.session)
        assert.equal(value(), 0, 'exactly10s is not strictly over10s')
        assert.equal(receipt()?.finishTime ?? 0, 0)
        f.call('GamePause', { operate: true, game_time: String(f.time.now * 1000) })
        assert.equal(f.state().mountNoFoodRuntime, undefined)
        f.time.now += 100
        f.call('GamePause', { operate: false, game_time: String(f.time.now * 1000) })
        const resumed = f.state().mountNoFoodRuntime.start
        assert.equal(resumed, f.time.now)
        f.time.now += 6
        f.call('UseItem', { itemid: 9002901, num: 1, args: ['1', a] })
        assert(f.state().pets.find((p) => p.guid === a).satiety_val > 0)
        assert.equal(f.state().mountNoFoodRuntime, undefined, 'actual feeding interrupts the empty interval')
        f.mount(b)
        f.time.now += 6
        edit((s) => {
            s.pets.find((p) => p.guid === a).satiety_val = 0
        })
        f.mount(a)
        assert.equal(
            f.state().mountNoFoodRuntime.start,
            f.time.now,
            'another real empty instance starts its own interval',
        )
        f.time.now += 6
        f.leave()
        assert.equal(f.state().mountNoFoodRuntime, undefined)
        assert.equal(value(), 0, 'separate short rides are never summed')
        f.mount(b)
        f.time.now += 6
        f.call('WorldPoint', { point_id: f.state().world.point_id })
        assert.equal(
            f.state().mountNoFoodRuntime.start,
            f.time.now,
            'same-map teleport interrupts without changing ride selection',
        )
        f.time.now += 6
        f.game.closeFoodSession(f.session)
        assert.equal(f.state().mountNoFoodRuntime, undefined)
        f.time.now += 500
        relog()
        assert.equal(f.state().mountNoFoodRuntime, undefined)
        assert.equal(value(), 0, 'saved pose/ride and offline time cannot restore a continuous interval')
        f.mount(b)
        const finalStart = f.time.now
        f.time.now += 5
        f.mount(b)
        assert.equal(f.state().mountNoFoodRuntime.start, finalStart)
        f.time.now += 6
        edit(
            (s) => {
                s.mountNoFoodPendingCheckpoint = true
            },
            { defer: true },
        )
        const before = structuredClone(f.state()),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            type = protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        protocol.encode = function (kind, ...args) {
            if (kind === type) {
                intercepted = true
                throw Error('mount-empty-achievement-codec')
            }
            return encode.call(this, kind, ...args)
        }
        assert.throws(() => f.game.tick(f.session.id, f.session), /mount-empty-achievement-codec/)
        assert(intercepted)
        protocol.encode = encode
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), disk)
        assert.equal(f.store.pending.get(f.session.id), pending)
        assert(f.game.tick(f.session.id, f.session).some((p) => p.id === 9900))
        assert.equal(value(), 10)
        assert.equal(f.state().mountNoFoodProgress.maxSeconds, 11)
        assert.equal(f.state().mountNoFoodProgress.witness.mount, b)
        assert(receipt().finishTime > 0)
        assert.equal(storedPlayer(f.store, f.session.id).mountNoFoodProgress.revision, 1)
        const revision = f.state().mountNoFoodProgress.revision
        f.mount(b)
        f.game.tick(f.session.id, f.session)
        assert.equal(f.state().mountNoFoodProgress.revision, revision)
        f.call('AchievementReward', { u32: 4020049 })
        assert.equal(receipt().claimed, true)
        relog()
        assert.equal(receipt().claimed, true)
        assert.equal(value(), 10)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
