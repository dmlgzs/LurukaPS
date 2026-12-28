import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

test('native regional NUM accumulates distinct eligible finishes, survives replay and corrects the old one-shot receipt without reclaiming rewards', () => {
    let peer
    const f = petModelFixture('regional-playable-exploration-current'),
        call = (name, data) => {
            try {
                return f.call(name, data, peer ?? f.session)
            } catch (error) {
                error.message += ` [${name}:${data?.playId ?? data?.u32 ?? ''}]`
                throw error
            }
        },
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        finish = (id, score = 0) => call('PlayableFinish', { playId: id, index: 0, score }),
        experience = () => f.state().exploration.map_info.find((r) => r.map_id === 100)?.exp ?? 0,
        mission = () => f.state().exploration.mission_info.find((r) => r.exploration_id === 100004704),
        login = () => {
            peer = {}
            return call('EnterGame', { open_id: f.name })
        }
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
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
        assert(!call('PlayableStart', { u32: 10040 }).some((p) => p.id === 9125))
        const started = f.state()
        assert.throws(() => finish(10040), /has not completed/)
        assert.deepEqual(f.state(), started)
        assert(!call('PlayableStep', { playId: 10040, is_step: true, finish_step: 5 }).some((p) => p.id === 9125))
        assert(!call('PlayableStep', { playId: 10040, is_step: true, finish_step: 10 }).some((p) => p.id === 9125))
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
        assert.deepEqual(decode(progress).mission_info, [{ exploration_id: 100004704, num: 1, complete: false }])
        assert.equal(experience(), 20)
        // Current native0601842a multiplies NUM*20, and0600196f displays
        // NUM/target. The current filtered world snapshot has25 targets here.
        const nativeView = (r) => ({ text: `${r.num}/25`, earned: Math.min(r.num, 25) * 20, done: r.complete })
        assert.deepEqual(nativeView(mission()), { text: '1/25', earned: 20, done: false })
        assert(!finish(10040).some((p) => p.id === 9125))
        call('PlayableStart', { u32: 10039 })
        call('PlayableStep', { playId: 10039, is_step: true, finish_step: 10 })
        assert(finish(10039, 1).some((p) => p.id === 9125))
        assert.equal(experience(), 40)
        assert.deepEqual(nativeView(mission()), { text: '2/25', earned: 40, done: false })
        // Before replay deletes the mutable finish, preserve its old true
        // completion even when upgrading from a save without the new ledger.
        f.store.transact(f.session.id, 0, (s) => {
            delete s.regionalPlayableExploration
        })
        call('PlayableStart', { u32: 10039 })
        assert.equal(f.state().playableFinishes[10039], undefined)
        call('PlayableCancel', { playId: 10039 })
        login()
        assert.equal(experience(), 40)
        call('PlayableStart', { u32: 10041 })
        call('PlayableStep', { playId: 10041, is_step: true, finish_step: 10 })
        finish(10041, 1)
        assert.equal(experience(), 60)
        assert.deepEqual(nativeView(mission()), { text: '3/25', earned: 60, done: false })
        call('PlayableStart', { u32: 10039 })
        call('PlayableStep', { playId: 10039, is_step: true, finish_step: 10 })
        assert(!finish(10039, 2).some((p) => p.id === 9125))
        assert.equal(experience(), 60)
        // Exact v1 shape: it paid only one20 and prematurely marked complete.
        // Existing level/claims are a trusted independent progress checkpoint.
        const inventory = structuredClone(f.state().player.sbag_infos)
        f.store.transact(f.session.id, 0, (s) => {
            delete s.regionalPlayableExploration
            s.exploration = {
                map_info: [{ map_id: 100, lv: 2, exp: 20, rewards: [1, 2] }],
                mission_info: [{ exploration_id: 100004704, num: 1, complete: true }],
            }
            s.playableFinishes[62071] = { play_id: 62071, map_id: 100, score: 0, reward_info: 0 }
        })
        login()
        assert.equal(experience(), 60)
        assert.equal(f.state().exploration.map_info[0].lv, 2)
        assert.deepEqual(f.state().exploration.map_info[0].rewards, [1, 2])
        assert.deepEqual(f.state().player.sbag_infos, inventory)
        assert.deepEqual(nativeView(mission()), { text: '3/25', earned: 60, done: false })
        assert.equal(Object.keys(f.state().regionalPlayableExploration.entries).length, 3)
        assert(!f.state().exploration.mission_info.some((m) => m.exploration_id === 100003704))
        login()
        assert.equal(experience(), 60)
    } finally {
        f.store.close()
    }
})
