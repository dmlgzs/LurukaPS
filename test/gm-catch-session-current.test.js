import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { releaseGmBattleSession } from '../src/gm-session-battle.js'
import policy from '../configs/pet-catch-policy.json' with { type: 'json' }

test('default probabilistic catches and session-only GM guarantees share queries, preserve receipts and isolate rollback/reconnect/other players', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-catch-session-')),
        oldLog = process.env.LURUKAPS_REWARD_SOURCE_LOG,
        f = petModelFixture('gm-catch-session-current'),
        id = ((3n << 56n) | 200940n).toString(),
        cardId = 1000001,
        peer = {},
        old = f.session
    let current = old
    const call = (name, body = {}, session = current) => f.call(name, body, session),
        read = (name, frames) => {
            const entry = f.protocol.byName.get('CSProto' + name),
                frame = frames.find((r) => r.id === entry.id)
            assert(frame, name)
            return f.protocol.decode(entry.rsp, frame.payload)
        },
        query = (session = current) =>
            read('KiboCatchProbability', call('KiboCatchProbability', { cardId, objId: id }, session)).probability,
        gm = (text) => call('GMCommand', modelCommand(text, [])),
        snapshot = () => ({
            state: structuredClone(f.state()),
            sql: f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(current.id),
            pending: structuredClone([...f.store.pending]),
        }),
        setup = (session) => {
            f.store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
            call('EnterWorldMap', { map_id: 100, point_id: 10045 }, session)
            call('MapLoadFinish', {}, session)
            call('GMCommand', modelCommand('give', [3, cardId, 3]), session)
            const s = f.store.load(session.id).state,
                manager = s.player.group_mgrs.find((r) => r.type === 1),
                control = manager.groups.find((r) => r.id === manager.cur_group).control,
                pos = f.tables
                    .find('worldmap_100', 200940)
                    .position.split('|')
                    .map((r) => Math.round(Number(r) * 100))
            call(
                'StateUpdate',
                {
                    move_msg: {
                        map_id: 100,
                        move: [{ uuid: control, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
                    },
                },
                session,
            )
            call('TryCreateWorldObj', { objs: [id] }, session)
        },
        reserve = (label) =>
            read('CatchPetCard', call('CatchPetCard', { is_create: true, item_id: cardId, client_param: label }))
                .catch_key,
        catchPet = (key) =>
            read('CatchPet', call('CatchPet', { tar_id: id, item_id: cardId, catch_key: key, day_weather: 1 }))
    const encode = f.protocol.encode.bind(f.protocol)
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(directory, 'reward-source.jsonl')
    try {
        assert.equal(policy.strategy, 'current-client')
        assert.equal(policy.currentModel.approved, true)
        setup(current)
        const base = query()
        assert(base > 0 && base < 10000)
        f.game.rng = (maximum) => maximum - 1
        const failedKey = reserve('1'),
            failed = catchPet(failedKey)
        assert.equal(failed.success, false, 'default service uses the actual probability instead of guaranteed capture')
        assert.equal(f.state().petCatchCards[failedKey].state, 'failed')
        const real = query(),
            before = snapshot(),
            gmType = f.protocol.byName.get('CSProtoGMCommandsSync').rsp
        assert(real > 0 && real < 10000)
        f.protocol.encode = (type, value) => {
            if (type === gmType) throw Error('gm-catch-codec')
            return encode(type, value)
        }
        assert.throws(() => gm('catchalways'), /gm-catch-codec/)
        f.protocol.encode = encode
        assert.deepEqual(snapshot(), before)
        assert.equal(query(), real, 'failed GM response cannot publish the session option')
        assert.throws(
            () => call('GMCommands', { cmds: [modelCommand('catchalways', []), modelCommand('unknown-command', [])] }),
            /Unknown GM command/,
        )
        assert.equal(query(), real, 'an aborted command batch cannot publish the option')
        const chat = call('AddChat', {
            target: { chat_type: 2 },
            type: 0,
            msg: Buffer.from('/catchalways').toString('base64'),
        })
        assert(chat.every((r) => !r.audience && !r.recipient))
        const enabled = snapshot()
        assert.equal(query(), 10000)
        assert.deepEqual(snapshot(), enabled, 'probability lookup stays read-only with the override enabled')
        assert.equal(catchPet(failedKey).success, false, 'enabling cannot rewrite a previous failed receipt')
        call('EnterGame', { open_id: 'gm-catch-session-peer' }, peer)
        setup(peer)
        assert(query(peer) < 10000, 'another account on the same service still uses probability')
        assert.equal(query(), 10000)
        current = {}
        call('EnterGame', { open_id: 'gm-catch-session-current' })
        assert.equal(query(), real, 'a fresh login connection resets the option')
        gm('catchalways')
        releaseGmBattleSession(f.tables, old)
        assert.equal(query(), 10000, 'late cleanup of the old connection cannot clear the new owner')
        gm('catchalways off')
        assert.equal(query(), real)
        const key = reserve('2')
        gm('catchalways on')
        const success = catchPet(key)
        assert.equal(success.success, true)
        assert.equal(success.rand_rate, 1)
        assert.equal(f.state().petCatchCards[key].result.probability, 10000)
        assert(f.state().pets.some((r) => r.guid === success.guid))
        gm('catchalways off')
        const once = f.state().pets.length
        assert.equal(catchPet(key).guid, success.guid)
        assert.equal(f.state().pets.length, once)
        assert.equal(catchPet(failedKey).success, false)
    } finally {
        f.protocol.encode = encode
        for (const session of [old, current, peer]) releaseGmBattleSession(f.tables, session)
        f.store.close()
        if (oldLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = oldLog
        assert.equal(path.dirname(directory), os.tmpdir())
        assert(path.basename(directory).startsWith('gm-catch-session-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
