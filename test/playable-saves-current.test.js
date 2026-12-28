import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Game } from '../src/game.js'
import { registerPlayableSaves } from '../src/handlers/playable-saves.js'
import { Store } from '../src/store.js'

test('9408 groups existing archives once in request order, retaining missing groups and subrecord order', () => {
    let query,
        reads = 0
    registerPlayableSaves((name, handler) => {
        if (name === 'PlayableGetSaveData') query = handler
    })
    const playableSaves = {}
    for (const id of [10077, 62026, 62035])
        for (const sub_id of [2, 1]) {
            playableSaves[id + ':' + sub_id] = Object.freeze({
                get play_id() {
                    reads++
                    return id
                },
                sub_id,
                save_data: 'Ag==',
            })
        }
    const c = { state: { playableSaves: Object.freeze(playableSaves) } }
    const { save_data } = query(c, { play_ids: [62035, 10039, 10077, 62035] })
    assert.equal(reads, 6)
    assert.deepEqual(
        save_data.map((row) => [row.play_id, row.sub_id]),
        [
            [62035, 1],
            [62035, 2],
            [10039, 0],
            [10077, 1],
            [10077, 2],
        ],
    )
    reads = 0
    assert.deepEqual(query(c, {}), { save_data: [] })
    assert.equal(reads, 0)
})

test('current archive wire correlation and missing-play records survive binary updates, read-only queries, codec failure and cold login', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'current-playable-archive-')),
        filename = path.join(directory, 'private.sqlite'),
        config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        upload = protocol.byName.get('CSProtoPlayableUploadSaveData'),
        download = protocol.byName.get('CSProtoPlayableGetSaveData'),
        playId = 62026,
        missingId = 62035,
        // The server stores opaque bytes, not a guessed archive object schema.
        binary = Buffer.from([0, 255, 128, 1, 0, 32]).toString('base64')
    assert(tables.find('playable', playId) && tables.find('playable', missingId))
    let store, game, session, sequence
    const open = () => {
        store = new Store(filename)
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
        session = {}
        sequence = 1
    }
    const call = (name, request = {}) => {
        const route = protocol.byName.get('CSProto' + name),
            packets = game.dispatch(session, {
                id: route.id,
                seq: sequence++,
                payload: protocol.encode(route.req, request),
            })
        const packet = packets.find((row) => row.id === route.id)
        assert(packet, 'request must have its own response')
        return protocol.decode(route.rsp, packet.payload)
    }
    const login = (account = 'current-playable-archive') => call('EnterGame', { open_id: account })
    const snapshot = () => ({
        state: structuredClone(store.load(session.id).state),
        sql: store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        pending: structuredClone([...store.pending]),
        changes: store.db.prepare('SELECT total_changes() AS value').get().value,
    })
    try {
        open()
        login()
        const absent = snapshot()
        assert.deepEqual(call('PlayableGetSaveData', { play_ids: [playId, missingId, playId] }).save_data, [
            { play_id: playId, sub_id: 0, save_data: '' },
            { play_id: missingId, sub_id: 0, save_data: '' },
        ])
        assert.deepEqual(snapshot(), absent, 'pre-start reads neither start playables nor write player data')
        const rows = [
            { play_id: playId, sub_id: 1, save_data: binary },
            { play_id: playId, sub_id: 2, save_data: 'AQ==' },
        ]
        assert.equal(call('PlayableUploadSaveData', { key_id: 1, save_data: rows }).key_id, 1)
        const beforeFailure = snapshot(),
            encode = protocol.encode.bind(protocol)
        protocol.encode = (name, value) => {
            if (name === upload.rsp) throw Error('archive-upload-codec')
            return encode(name, value)
        }
        assert.throws(
            () => call('PlayableUploadSaveData', { key_id: 2, save_data: [{ ...rows[1], save_data: 'Ag==' }] }),
            /archive-upload-codec/,
        )
        assert.deepEqual(snapshot(), beforeFailure)
        protocol.encode = encode
        assert.equal(
            call('PlayableUploadSaveData', { key_id: 2, save_data: [{ ...rows[1], save_data: 'Ag==' }] }).key_id,
            2,
        )
        const settled = snapshot()
        protocol.encode = (name, value) => {
            if (name === download.rsp) throw Error('archive-download-codec')
            return encode(name, value)
        }
        assert.throws(() => call('PlayableGetSaveData', { play_ids: [playId, missingId] }), /archive-download-codec/)
        assert.deepEqual(snapshot(), settled)
        protocol.encode = encode
        const expected = [rows[0], { ...rows[1], save_data: 'Ag==' }, { play_id: missingId, sub_id: 0, save_data: '' }]
        assert.deepEqual(call('PlayableGetSaveData', { play_ids: [playId, missingId] }).save_data, expected)
        assert.deepEqual(snapshot(), settled, 'read path preserves the accepted bytes and SQL/pending state')
        store.close()
        store = undefined
        open()
        login()
        assert.deepEqual(call('PlayableGetSaveData', { play_ids: [playId, missingId] }).save_data, expected)
        session = {}
        sequence = 1
        login('current-playable-archive-other')
        assert.deepEqual(call('PlayableGetSaveData', { play_ids: [playId] }).save_data, [
            { play_id: playId, sub_id: 0, save_data: '' },
        ])
    } finally {
        store?.close()
        assert.equal(path.dirname(directory), os.tmpdir())
        assert(path.basename(directory).startsWith('current-playable-archive-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
