import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { storedPlayer } from './stored-player-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { journeyModel, observeJourney } from '../src/journey.js'
import {
    playableCompletionRule,
    playableCompletionValue,
    recordPlayableCompletion,
} from '../src/playable-completion-progress.js'

test('current mount and altar Finish credit permanent type goals once, survive replay, and roll back journey publication failure', () => {
    const f = petModelFixture('journey-playable-completion-current')
    let peer = f.session
    const call = (name, data = {}) => f.call(name, data, peer),
        state = f.state,
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        target = (id) => state().journey.targets[id],
        tokens = (type) => [13060, 0, type, 1]
    try {
        const model = journeyModel(f.tables)
        assert.deepEqual(
            model.targets.filter((r) => r.tokens[0] === 13060).map((r) => [r.id, r.supported]),
            [
                [1010006, true],
                [3070206, true],
            ],
        )
        for (const invalid of [
            [13060, 100014, 2, 1],
            [13060, 0, 999999, 1],
            [13060, 0, 2, 2],
        ])
            assert.equal(playableCompletionRule(f.tables, invalid), false)
        const legacy = structuredClone(state())
        legacy.playableFinishes = { 10077: { play_id: 10077, map_id: 100, score: 3, reward_info: 14, finished_at: 1 } }
        legacy.journey.targets[1010006] = { value: 1, complete: false, claimed: false }
        observeJourney(f.tables, legacy, [13060], 1800000000)
        assert.equal(playableCompletionValue(f.tables, legacy, tokens(2)), 0)
        assert.deepEqual(legacy.journey.targets[1010006], { value: 0, complete: false, claimed: false })
        legacy.journey.targets[1010006] = { value: 1, complete: true, claimed: true }
        observeJourney(f.tables, legacy, [13060], 1800000000)
        assert.deepEqual(legacy.journey.targets[1010006], { value: 1, complete: true, claimed: true })
        assert.equal(legacy.playableCompletionProgress, undefined)
        assert.equal(
            recordPlayableCompletion(f.tables, legacy, f.tables.find('playable', 62035), {
                play_id: 62035,
                map_id: 100,
                finished_at: 1,
            }),
            false,
        )
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const start = (id) => {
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
        }
        start(10077)
        assert.equal(f.tables.find('playable', 10077).type, 2)
        const started = structuredClone(state()),
            startedDisk = disk()
        assert.throws(() => call('PlayableFinish', { playId: 10077 }), /has not completed/)
        assert.deepEqual(state(), started)
        assert.deepEqual(disk(), startedDisk)
        call('PlayableStep', { playId: 10077, is_step: true, finish_step: 10 })
        assert.equal(playableCompletionValue(f.tables, state(), tokens(2)), 0)
        assert.equal(target(1010006).complete, false)
        const ready = structuredClone(state()),
            readyDisk = disk(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'SCProtoJourneySync') throw Error('playable-journey-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => call('PlayableFinish', { playId: 10077, score: 1 }), /playable-journey-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(state(), ready)
        assert.deepEqual(disk(), readyDisk)
        const result = call('PlayableFinish', { playId: 10077, score: 1 }),
            journey = result.find((p) => p.id === 11880),
            ack = f.protocol.byName.get('CSProtoPlayableFinish').id
        assert(journey)
        assert(result.findIndex((p) => p.id === 9400) < result.indexOf(journey))
        assert(result.indexOf(journey) < result.findIndex((p) => p.id === ack))
        assert.equal(decode(journey).journey_target.find((r) => r.target_id === 1010006).target_reward_status, 1)
        assert.equal(target(1010006).complete, true)
        assert.equal(target(3070206).complete, false)
        assert.equal(state().playableCompletionProgress.revision, 1)
        assert.equal(state().playableCompletionProgress.entries['100:10077'].type, 2)
        assert(!call('PlayableFinish', { playId: 10077, score: 1 }).some((p) => p.id === 11880))
        start(10077)
        assert.equal(state().playableFinishes[10077], undefined)
        assert.equal(playableCompletionValue(f.tables, state(), tokens(2)), 1)
        call('PlayableCancel', { playId: 10077 })
        assert.equal(state().playableCompletionProgress.revision, 1)
        start(10145)
        assert.equal(f.tables.find('playable', 10145).type, 14)
        call('PlayableStep', { playId: 10145, is_step: true, finish_step: 20 })
        const altar = call('PlayableFinish', { playId: 10145, score: 1 })
        assert(altar.some((p) => p.id === 11880))
        assert.equal(target(3070206).complete, true)
        assert.equal(state().playableCompletionProgress.revision, 2)
        const facts = new Map()
        assert.equal(playableCompletionValue(f.tables, state(), tokens(2), facts), 1)
        assert.equal(playableCompletionValue(f.tables, state(), tokens(14), facts), 1)
        const ledger = structuredClone(state().playableCompletionProgress)
        assert.deepEqual(storedPlayer(f.store, f.session.id).playableCompletionProgress, ledger)
        peer = {}
        call('EnterGame', { open_id: f.name })
        assert.deepEqual(state().playableCompletionProgress, ledger)
        assert.equal(target(1010006).complete, true)
        assert.equal(target(3070206).complete, true)
    } finally {
        f.store.close()
    }
})
