import test from 'node:test'
import assert from 'node:assert/strict'
import { targetFixture, protocol } from './team-v2-target-change-fixture.js'
import { startEntrust } from '../src/handlers/entrust.js'
import { ErrorCode } from '../src/error-codes.js'

test('current preparation persists two timed phases and cancels stale contexts before a real atomic entry handoff', () => {
    const f = targetFixture({ count: 2 }),
        teams = f.game.teamV2,
        p = teams.preparation,
        room = () => f.room(),
        record = () => p.get(room().id),
        start = () => f.call(0, 'TeamV2StartPrepare', { team_id: room().id }),
        ready = (who, cancel = false) => f.call(who, 'TeamV2Prepare', { team_id: room().id, cancel }),
        payload = (packets, reason) => {
            const id = protocol.byName.get('CSProtoTeamV2TeamUpdateNotify').id
            return packets
                .filter((row) => row.id === id)
                .map((row) => protocol.decode(protocol.byId.get(id).rsp, row.payload))
                .find((row) => row.reason === reason)
        },
        sequences = () => f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all()
    let fault = false,
        entered = 0
    const enter = (c, current) => {
        const admission = teams.runs.admit(c, current),
            states = new Map()
        for (const member of admission.run.members) {
            const state = member.id === c.id ? c.state : c.editPlayer(member.id)
            states.set(member.id, state)
            startEntrust(
                {
                    ...c,
                    id: member.id,
                    state,
                    previousMapId: state.world.map_id,
                    combatSessionId: teams.connectionKey(member.id),
                    pushBefore: () => {},
                    push: () => {},
                },
                admission.compiled.definition.configId,
                false,
                admission.compiled.definition.kind,
            )
            if (fault) throw Error('injected-preparation-entry-failure')
        }
        teams.runs.bindScenes(c)
        teams.commitRoom(
            c,
            { ...teams.roomFor(c.id), state: 4, play: { map_id: admission.run.map_id, line_id: 0 } },
            0,
            { states },
        )
        entered++
    }
    try {
        f.create()
        assert.equal(teams.backend, null)
        assert.throws(start, (error) => error.code === ErrorCode.FunctionClosed)
        assert.equal(record(), null)
        p.enter = enter
        // Internal qualification adapter only. No claim that a production
        // backend with only these callbacks is complete or is being enabled.
        teams.backend = { startPrepare: (c, r) => p.startPrepare(c, r), prepare: (c, r, q) => p.prepare(c, r, q) }
        const first = start(),
            begin = record()
        assert.equal(room().state, 2)
        assert.deepEqual(room().ready, [], 'Start request is not an invented client ready acknowledgement')
        assert.equal(begin.prepare_ms, 30000)
        assert.equal(begin.start_ms, 5000)
        assert.equal(payload(first, 3).team.pre_start_time, String(f.now() * 1000))
        f.advance(1)
        start()
        assert.equal(record().created_ms, begin.created_ms)
        assert.equal(record().deadline_ms, begin.deadline_ms, 'A retry must not extend the current time window')
        ready(0)
        assert.deepEqual(room().ready, [f.id(0)])
        const cancelled = ready(1, true)
        assert.equal(room().state, 1)
        assert.equal(record().status, 'cancelled')
        assert(payload(cancelled, 16))
        start()
        f.advance(30)
        ready(1) // Expiry must commit even when discovered by a late request.
        assert.equal(room().state, 1)
        assert.equal(record().status, 'expired')
        start()
        const oldToken = f.sessions[1].token
        f.sessions[1].token += '-replaced'
        p.maintenance(f.now())
        assert.equal(record().status, 'changed')
        assert.equal(room().state, 1)
        f.sessions[1].token = oldToken

        start()
        ready(0)
        f.advance(1)
        const all = ready(1),
            countdown = record()
        assert.equal(room().state, 3)
        assert.equal(payload(all, 6).team.start_time, String(f.now() * 1000))
        ready(1)
        assert.equal(record().deadline_ms, countdown.deadline_ms)
        f.advance(4)
        p.maintenance(f.now())
        assert.equal(room().state, 3)
        assert.equal(entered, 0)
        const beforeStates = [0, 1].map((who) => structuredClone(f.state(who))),
            beforeSeq = sequences()
        fault = true
        f.advance(1)
        p.maintenance(f.now())
        assert.equal(room().state, 1)
        assert.equal(record().status, 'check_failed')
        assert.equal(room().run_id, undefined)
        assert.deepEqual(
            [0, 1].map((who) => f.state(who)),
            beforeStates,
            'Partial participant moves must roll back before cancellation',
        )
        assert.deepEqual(sequences(), beforeSeq)
        assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM team_v2_runs').get().n, 0)

        fault = false
        start()
        ready(0)
        ready(1)
        f.advance(5)
        p.maintenance(f.now())
        assert.equal(entered, 1)
        assert.equal(record().status, 'handed_off')
        assert.equal(room().state, 4)
        const run = teams.runs.read(room().run_id)
        assert.equal(run.phase, 'loading')
        for (const member of run.members) {
            const state = f.state(member.id === f.id(0) ? 0 : 1)
            assert.equal(state.sharedTeamRun.id, run.id)
            assert.equal(state.sharedTeamRun.lease, member.lease)
            assert.equal(state.world.map_id, run.map_id)
        }
        p.maintenance(f.now() + 5)
        assert.equal(entered, 1, 'The durable handoff receipt must prevent re-entering the same party')
    } finally {
        teams.backend = null
        f.close()
    }
})
