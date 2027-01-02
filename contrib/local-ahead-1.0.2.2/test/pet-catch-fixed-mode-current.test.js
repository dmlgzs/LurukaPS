import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Protocol } from '../src/protocol.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { startServer } from '../src/server.js'
import { calculatePetCatchRate, fixedCatchMode } from '../src/pet-catch-rate.js'
import { catchCardDefinition } from '../src/pet-catch-policy.js'
import { ErrorCode } from '../src/error-codes.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

const config = configuration(),
    targetId = '288230376151813800',
    normalCardId = 1000001,
    fixedCardId = 1000091
class CurrentTables extends Tables {
    constructor(modify = {}) {
        super(config.tables)
        this.modify = modify
    }
    get(name) {
        const rows = super.get(name)
        return this.modify[name] ? this.modify[name](rows) : rows
    }
    find(name, id) {
        if (this.modify[name]) return this.get(name).find((row) => row.id === Number(id))
        return super.find(name, id)
    }
}
function fixture(name, modify) {
    const tables = new CurrentTables(modify),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1
    const call = (message, body = {}) => {
        const entry = protocol.byName.get('CSProto' + message)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, body) })
    }
    call('EnterGame', { open_id: 'pet-catch-fixed-' + name })
    const graph = new TaskGraphs(tables).get(106002)
    store.transact(session.id, 0, (state) => {
        state.world.map_id = 102
        state.world.point_id = 102001
        state.tasks = [
            {
                task_id: 106002,
                nodes: [{ ...makeNode(graph, 56, state), client_before: true }],
                finish_nodes: [1],
                reward_nodes: [],
            },
        ]
        state.taskRecords = [{ task_id: 106001, count: 1, time: 1 }]
        state.player.sbag_infos.items = []
    })
    const query = (request = { cardId: normalCardId, objId: targetId }) => {
        const entry = protocol.byName.get('CSProtoKiboCatchProbability'),
            packet = call('KiboCatchProbability', request).find((packet) => packet.id === entry.id)
        assert(packet, 'KiboCatchProbability response')
        return protocol.decode(entry.rsp, packet.payload)
    }
    return { tables, store, game, session, query, state: () => store.load(session.id).state }
}
const gameConfig = (pattern) => (error) => error.code === ErrorCode.GameConfig && pattern.test(error.message)

test('fixedCatchMode normalizes the client bool export to 1/0 and rejects every other shape', () => {
    for (const [raw, expected] of [
        [true, 1],
        [false, 0],
        [1, 1],
        [0, 0],
    ])
        assert.equal(fixedCatchMode({ isFixed: raw }), expected)
    for (const raw of [2, -1, 'x', '1', null, undefined, NaN, 1.5])
        assert.throws(() => fixedCatchMode({ isFixed: raw }), gameConfig(/Invalid fixed catch mode/), String(raw))
})

test('pet_catchitem isFixed=false computes the normal formula, isFixed=true uses fixedValue', () => {
    const f = fixture('rows')
    try {
        const cards = f.tables.get('pet_catchitem'),
            normal = cards.find((row) => row.type === 1),
            fixed = cards.find((row) => row.type === 10)
        assert.equal(normal.isFixed, false)
        assert.equal(fixed.isFixed, true)
        assert.equal(fixed.fixedValue, 10000)
        assert.equal(catchCardDefinition(f.tables, normalCardId).config, normal)
        assert.equal(catchCardDefinition(f.tables, fixedCardId).config, fixed)
        // The real bool rows now pass: false through the full authoritative
        // formula, true straight to fixedValue without target inputs.
        assert.deepEqual(f.query(), { cardId: normalCardId, objId: targetId, probability: 10000 })
        assert.deepEqual(f.query({ cardId: fixedCardId, objId: targetId }), {
            cardId: fixedCardId,
            objId: targetId,
            probability: 10000,
        })
        assert.equal(calculatePetCatchRate(f.tables, fixed, {}), 10000)
        assert.equal(calculatePetCatchRate(f.tables, { ...fixed, fixedValue: 5000 }, {}), 5000)
    } finally {
        f.store.close()
    }
    const g = fixture('fixed-value', {
        pet_catchitem: (rows) => rows.map((row) => (row.type === 10 ? { ...row, fixedValue: 2500 } : row)),
    })
    try {
        assert.equal(g.query({ cardId: fixedCardId, objId: targetId }).probability, 2500)
    } finally {
        g.store.close()
    }
})

test('invalid isFixed, fixedValue and catchModulus stay GameConfig errors', () => {
    const cases = [
        ['fixed-2', { pet_catchitem: (rows) => rows.map((r) => (r.type === 1 ? { ...r, isFixed: 2 } : r)) }, normalCardId, /Invalid fixed catch mode/],
        ['fixed-x', { pet_catchitem: (rows) => rows.map((r) => (r.type === 1 ? { ...r, isFixed: 'x' } : r)) }, normalCardId, /Invalid fixed catch mode/],
        ['fixed-null', { pet_catchitem: (rows) => rows.map((r) => (r.type === 1 ? { ...r, isFixed: null } : r)) }, normalCardId, /Invalid fixed catch mode/],
        ['fixed-undefined', { pet_catchitem: (rows) => rows.map((r) => (r.type === 1 ? { ...r, isFixed: undefined } : r)) }, normalCardId, /Invalid fixed catch mode/],
        ['value-x', { pet_catchitem: (rows) => rows.map((r) => (r.type === 10 ? { ...r, fixedValue: 'x' } : r)) }, fixedCardId, /Invalid fixed catch probability/],
        ['value-bool', { pet_catchitem: (rows) => rows.map((r) => (r.type === 10 ? { ...r, fixedValue: true } : r)) }, fixedCardId, /Invalid fixed catch probability/],
        ['modulus-bool', { pet_catchitem: (rows) => rows.map((r) => (r.type === 1 ? { ...r, catchModulus: true } : r)) }, normalCardId, /Invalid catch card modulus/],
    ]
    for (const [name, modify, cardId, pattern] of cases) {
        const f = fixture(name, modify)
        try {
            assert.throws(() => f.query({ cardId, objId: targetId }), gameConfig(pattern), name)
        } finally {
            f.store.close()
        }
    }
})

test('invalid targets and cards keep their existing error codes', () => {
    const f = fixture('errors')
    try {
        assert.throws(() => f.query({ cardId: normalCardId, objId: '1' }), (e) => e.code === ErrorCode.InvalidTarget)
        assert.throws(() => f.query({ cardId: normalCardId, objId: '0' }), (e) => e.code === ErrorCode.CatchParamErr)
        assert.throws(() => f.query({ cardId: 0, objId: targetId }), (e) => e.code === ErrorCode.CatchParamErr)
        assert.throws(() => f.query({ cardId: 999999, objId: targetId }), gameConfig(/Missing catch card item configuration/))
    } finally {
        f.store.close()
    }
})

test('a failed catch probability query still answers the client with its error code', { timeout: 120000 }, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-catch-error-')),
        settings = {
            ...configuration(),
            host: '127.0.0.1',
            publicHost: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            database: path.join(directory, 'catch.sqlite'),
            diagnosticsFile: path.join(directory, 'diagnostics.jsonl'),
            crcDelay: 0,
            strongEncryption: false,
            stateFlushMs: 60000,
            entryWorldChatNoticeDelayMs: 3600000,
            cdnUrl: '',
            cdnBackupUrls: [],
        }
    let server, client
    try {
        server = await startServer(settings, { warn: () => {}, info: () => {} })
        server.game.clock = () => 1800000000
        client = await connectObtClient(server, [])
        await client.login('pet-catch-error-frame')
        const invalidCard = await client.call('KiboCatchProbability', { cardId: 0, objId: targetId })
        assert.equal(invalidCard.frame.id, server.protocol.byName.get('CSProtoKiboCatchProbability').id)
        assert.equal(invalidCard.frame.error, ErrorCode.CatchParamErr)
        assert.equal(invalidCard.frame.payload.length, 0)
        assert.equal(invalidCard.data, undefined)
        const invalidTarget = await client.call('KiboCatchProbability', { cardId: normalCardId, objId: '1' })
        assert.equal(invalidTarget.frame.error, ErrorCode.InvalidTarget)
        assert.equal(invalidTarget.data, undefined)
        assert.deepEqual(
            client.trace.filter((frame) => frame.error).map((frame) => frame.error),
            [ErrorCode.CatchParamErr, ErrorCode.InvalidTarget],
        )
    } finally {
        if (client) await client.close()
        if (server) await server.close()
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
