import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'

const profile = {
    fsm: 1080011,
    train: 311,
    hero: 108001,
    scenes: [6271, 6272],
    source: '4147911bddd3227ece162f370f7ad6cfb8a685cf5f1941ec60f2c36635792708',
}

test('current terara teaching retries only when timeout and missing retained element both hold before its target and heavy casts', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.equal(rule.sourceSha256, profile.source)
    assert.deepEqual(
        rule.ops.map((op) => op.kind),
        ['skill', 'skill', 'element', 'wait', 'skill', 'wait'],
    )
    assert.equal(rule.ops[1].retry.milliseconds, 2000)
    assert.equal(rule.ops[2].retry.milliseconds, 1500)
    assert.equal(rule.ops[2].id, 199)
    assert.deepEqual(rule.ops[2].executorTypes, [14])
    const f = teachingProfileFixture(profile),
        retire = (uid) => {
            const packet = f.elementFrame({ id: 150, operation: 2, uid })
            const request = f.protocol.decode(f.protocol.byId.get(packet.id).req, packet.payload)
            // Current op2 fills target/UID and verification but omits cfgId.
            delete request.battle_info[0].element_info.buff.cfg_id
            return f.frame('BattleInfoReduce', request)
        },
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        }
    try {
        reject()
        f.dispatch(f.skillFrame(10800112))
        assert.equal(f.proof().op, 1)
        const retryAt = f.proof().retry_at_ms
        f.advance(2000)
        const prematureHeavy = f.skillFrame(10800110, 1)
        f.dispatch(prematureHeavy)
        assert.equal(f.proof().op, 0, 'timeout with no retained element returns to the earlier cast')
        f.advance(1)
        f.dispatch(f.skillFrame(10800112))
        const retained = f.elementFrame({ id: 150, uid: 980001 })
        f.dispatch(retained)
        assert.equal(f.proof().condition_elements.length, 1)
        const incoming = f.elementFrame({ id: 150, operation: 7, uid: 980002 })
        f.dispatch(incoming)
        f.dispatch(retire(980002))
        assert.equal(
            f.proof().condition_elements.length,
            1,
            'freeing the incoming combine instance retains the original',
        )
        f.advance(2001)
        f.dispatch(f.skillFrame(10800105))
        assert.equal(f.proof().op, 2, 'elapsed timeout alone cannot reset while the controlling hero retains150')
        assert(f.proof().retry_at_ms > retryAt)
        f.advance(1500)
        f.dispatch(retire(980001))
        assert.equal(f.proof().op, 0, 'removing the original after the element-stage deadline triggers retry')
        f.dispatch(retained)
        assert.equal(f.proof().condition_elements.length, 0, 'replayed retired UID cannot resurrect presence')
        f.dispatch(f.elementFrame({ id: 199, executor: 'hero' }))
        f.dispatch(f.elementFrame({ id: 199, executor: 'enemy', receiver: 'enemy', operation: 10 }))
        assert.equal(f.proof().op, 0)
        f.advance(1)
        f.dispatch(f.skillFrame(10800112))
        f.dispatch(f.elementFrame({ id: 150, uid: 980003 }))
        f.dispatch(f.skillFrame(10800105))
        assert.equal(f.proof().op, 2)
        // Successful consumption can remove150 before199 is injected. Missing
        // element alone is not a timeout; the original guard remains an AND.
        f.dispatch(retire(980003))
        assert.equal(f.proof().op, 2)
        f.dispatch(f.elementFrame({ id: 199, executor: 'enemy', receiver: 'enemy' }))
        assert.equal(f.proof().op, 4, 'one successful overload exits without requiring another normal5')
        assert.equal(f.proof().retry_at_ms, undefined)
        f.reconnect()
        f.dispatch(prematureHeavy)
        assert.equal(f.proof().count, 0)
        f.advance(999)
        f.dispatch(f.skillFrame(10800110, 1))
        assert.equal(f.proof().count, 0)
        f.advance(1)
        const heavy = f.skillFrame(10800110, 1)
        f.dispatch(heavy)
        f.dispatch(heavy)
        assert.equal(f.proof().count, 1)
        for (let i = 0; i < 2; i++) {
            f.advance(1)
            f.dispatch(f.skillFrame(10800110, 1))
        }
        assert.equal(f.proof().op, rule.ops.length)
        f.advance(2999)
        reject()
        f.advance(1)
        kill()
        f.call('EndDungeonScene', { result: 3 })
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(profile.scenes[1])
        assert.throws(() => f.call('EndDungeonScene', { result: 3 }))
        f.killOrdinaryScene()
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
    } finally {
        f.store.close()
    }
})
