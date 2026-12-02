import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { achievementCatalogue, achievementSnapshot, achievementPoints } from '../src/achievements.js'
import { parseAchievementExpression } from '../src/achievement-expression.js'
import { compilePlayableCompletionConjunction } from '../src/playable-completion-progress.js'

test('current three-type playable achievement preserves ordered distinct completion leaves through replay, rollback and relogin', () => {
    const f = petModelFixture('playable-type-achievement-current')
    let peer = f.session
    const call = (name, data = {}) => f.call(name, data, peer),
        state = f.state,
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        current = () => state().achievements.entries[3020002],
        progress = (packets) =>
            packets.flatMap((p) => (p.id === 9900 ? decode(p).achievements : [])).find((r) => r.id === 3020002)
    try {
        const model = achievementCatalogue(f.tables),
            rule = model.rules.get(3020002)
        assert(rule.supported)
        assert.deepEqual(
            rule.playableCompound.leaves.map((p) => p[2]),
            [5, 18, 19],
        )
        for (const [text, param] of [
            ['13060#0#5#1||13060#0#18#1', 2],
            ['13060#0#5#1&&13060#0#5#1', 2],
            ['13060#1#5#1&&13060#0#18#1', 2],
            ['13060#0#5#2&&13060#0#18#1', 2],
            ['13060#0#5#1&&15049#0#0#100#1#400069#1', 2],
            [model.byId.get(3020002).finishCondition, 2],
        ])
            assert.equal(compilePlayableCompletionConjunction(f.tables, parseAchievementExpression(text), param), null)
        const cyclic = { type: 'and' }
        cyclic.left = cyclic
        cyclic.right = { type: 'leaf', tokens: [13060, 0, 5, 1] }
        assert.equal(compilePlayableCompletionConjunction(f.tables, cyclic, 3), null)
        const legacy = structuredClone(state())
        legacy.playableFinishes = { 10101: { play_id: 10101, map_id: 100, score: 3, reward_info: 14 } }
        legacy.achievements.entries[3020002] = { value: 3, finishTime: 0, claimed: false }
        const legacyWire = achievementSnapshot(f.tables, legacy, 1800000000).achievements.find((r) => r.id === 3020002)
        assert.deepEqual(legacyWire.count, [0, 0, 0])
        assert.equal(legacyWire.finish_time, '0')
        legacy.achievements.entries[3020002] = { value: 3, finishTime: 1, claimed: true }
        const terminalWire = achievementSnapshot(f.tables, legacy, 1800000000).achievements.find(
            (r) => r.id === 3020002,
        )
        assert.equal(terminalWire.finish_time, '1')
        assert.equal(terminalWire.is_reward, true)
        assert.deepEqual(terminalWire.count, [0, 0, 0])
        assert.equal(legacy.playableCompletionProgress, undefined)
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const ready = (id) => {
            const row = f.tables
                .get('worldmap_100')
                .find((r) => r.expandId === id && f.tables.find('world_spawner', r.spawnerId)?.objectType === 101)
            assert(row && !row.appearCond && !row.disappearCond)
            const manager = state().player.group_mgrs.find((r) => r.type === 1),
                hero = manager.groups.find((r) => r.id === manager.cur_group).control,
                pos = row.position.split('|').map((n) => Math.round(Number(n) * 100))
            call('StateUpdate', {
                move_msg: {
                    map_id: 100,
                    move: [{ uuid: hero, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
                },
            })
            call('PlayableStart', { u32: id })
            call('PlayableStep', { playId: id, is_step: true, finish_step: f.tables.find('playable', id).stepMax })
        }
        ready(10101)
        assert.equal(f.tables.find('playable', 10101).type, 5)
        const first = progress(call('PlayableFinish', { playId: 10101, score: 1 }))
        assert.deepEqual(first.count, [1, 0, 0])
        assert.equal(first.finish_time, '0')
        assert.equal(current().value, 1)
        assert.equal(progress(call('PlayableFinish', { playId: 10101, score: 1 })), undefined)
        ready(10101)
        assert.equal(state().playableFinishes[10101], undefined)
        assert.deepEqual(current().leafCounts, [1, 0, 0])
        call('PlayableCancel', { playId: 10101 })
        assert.equal(state().playableCompletionProgress.revision, 1)
        ready(12038)
        assert.equal(f.tables.find('playable', 12038).type, 18)
        const second = progress(call('PlayableFinish', { playId: 12038, score: 1 }))
        assert.deepEqual(second.count, [1, 1, 0])
        assert.equal(second.finish_time, '0')
        ready(12035)
        assert.equal(f.tables.find('playable', 12035).type, 19)
        const before = structuredClone(state()),
            beforeDisk = disk(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoAchievementSync') throw Error('playable-achievement-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => call('PlayableFinish', { playId: 12035, score: 2 }), /playable-achievement-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), beforeDisk)
        const packets = call('PlayableFinish', { playId: 12035, score: 2 }),
            last = progress(packets),
            ack = f.protocol.byName.get('CSProtoPlayableFinish').id
        assert.deepEqual(last.count, [1, 1, 1])
        assert(BigInt(last.finish_time) > 0n)
        assert(packets.findIndex((p) => p.id === 9400) < packets.findIndex((p) => p.id === 9900))
        assert(packets.findIndex((p) => p.id === 9900) < packets.findIndex((p) => p.id === ack))
        assert.equal(state().playableCompletionProgress.revision, 3)
        const points = achievementPoints(f.tables, state())
        call('AchievementReward', { u32: 3020002 })
        assert.equal(current().claimed, true)
        call('AchievementReward', { u32: 3020002 })
        assert.equal(achievementPoints(f.tables, state()), points)
        const completed = structuredClone(current()),
            ledger = structuredClone(state().playableCompletionProgress)
        assert.deepEqual(JSON.parse(disk().state).achievements.entries[3020002], completed)
        peer = {}
        call('EnterGame', { open_id: f.name })
        assert.deepEqual(current(), completed)
        assert.deepEqual(state().playableCompletionProgress, ledger)
    } finally {
        f.store.close()
    }
})
