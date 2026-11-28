import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

test('regional play counts only accepted final settlement through authored subarea ancestry, once with rollback and old-finish recovery', () => {
    const f = petModelFixture('regional-playable-exploration-current'),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        finish = (id, score = 0) => f.call('PlayableFinish', { playId: id, index: 0, score }),
        experience = () => f.state().exploration.map_info.find((r) => r.map_id === 100)?.exp ?? 0
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const source = f.tables
            .get('worldmap_100')
            .find((r) => r.expandId === 10040 && f.tables.find('world_spawner', r.spawnerId)?.objectType === 101)
        assert.equal(source.worldAreaIds, '100014')
        assert.equal(f.tables.find('world_area', 100014).mainArea, 100004)
        f.store.transact(f.session.id, 0, (s) => {
            const v = source.position.split('|').map((n) => Math.round(Number(n) * 100))
            s.world.pos = { x: v[0], y: v[1], z: v[2] }
            s.world.area_id = 0 // area notification timing is not the authored source.
        })
        assert(!f.call('PlayableStart', { u32: 10040 }).some((p) => p.id === 9125))
        const started = f.state()
        assert.throws(() => finish(10040), /has not completed/)
        assert.deepEqual(f.state(), started)
        assert(!f.call('PlayableStep', { playId: 10040, is_step: true, finish_step: 5 }).some((p) => p.id === 9125))
        assert(!f.call('PlayableStep', { playId: 10040, is_step: true, finish_step: 10 }).some((p) => p.id === 9125))
        assert.equal(experience(), 0)
        const ready = f.state(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoWorldExplorationSync') throw Error('regional-playable-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => finish(10040), /regional-playable-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), ready)
        const result = finish(10040),
            progress = result.find((p) => p.id === 9125),
            ack = f.protocol.byName.get('CSProtoPlayableFinish').id
        assert(result.findIndex((p) => p.id === 9400) < result.indexOf(progress))
        assert(result.indexOf(progress) < result.findIndex((p) => p.id === ack))
        assert.deepEqual(decode(progress).mission_info, [{ exploration_id: 100004704, num: 1, complete: true }])
        assert.equal(experience(), 20)
        assert(!finish(10040).some((p) => p.id === 9125))
        f.call('PlayableStart', { u32: 10039 })
        f.call('PlayableStep', { playId: 10039, is_step: true, finish_step: 10 })
        assert(!finish(10039, 1).some((p) => p.id === 9125))
        assert.equal(experience(), 20)
        // Old saved true finishes, plus one known ambiguous dual-root play.
        f.store.transact(f.session.id, 0, (s) => {
            s.exploration = { map_info: [], mission_info: [] }
            s.playableFinishes[62071] = { play_id: 62071, map_id: 100, score: 0, reward_info: 0 }
        })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(experience(), 20)
        assert(!f.state().exploration.mission_info.some((m) => m.exploration_id === 100003704))
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(experience(), 20)
    } finally {
        f.store.close()
    }
})
