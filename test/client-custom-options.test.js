import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
test('current18060 preserves partial option updates and omitted-string defaults across a database reopen', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'luruka-custom-options-'))
    let store = new Store(path.join(dir, 'test.sqlite'))
    let game = new Game(protocol, store, tables),
        session = {},
        sequence = 1
    const call = (name, req = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, req) })
    }
    try {
        assert.equal(protocol.byName.get('CSProtoSetClientCustomOptions').id, 18060)
        call('EnterGame', { open_id: 'custom-options' })
        // Exercise legacy accounts which do not yet have this optional field.
        store.transact(session.id, 0, (s) => {
            delete s.player.custom_options
        })
        call('SetClientCustomOptions', { entries: [{ key: 'OtherOption', val: 'abc' }] })
        call('SetClientCustomOptions', { entries: [{ key: 'MainTaskAllFinishedPopupShown', val: '1' }] })
        call('SetClientCustomOptions', { entries: [{ key: 'OtherOption', val: '' }] })
        const maps = String(tables.get('game').find((r) => r.title === 'PET_SPECIAL_MAP')?.value)
            .split('|')
            .map(Number)
        assert(maps.length > 0 && maps.every((n) => Number.isInteger(n) && n > 0))
        const unlock = `MythicalPetExploreTipUnlock_${maps[0]}`,
            cycle = `MythicalPetExploreTipCycle_${maps[0]}`
        call('SetClientCustomOptions', {
            entries: [
                { key: unlock, val: '1' },
                { key: cycle, val: '20261207' },
            ],
        })
        const entry = protocol.byName.get('CSProtoSetClientCustomOptions'),
            raw = { entries: [{ key: cycle }] }
        const decoded = protocol.decode(entry.req, protocol.encode(entry.req, raw))
        assert.equal(Object.hasOwn(decoded.entries[0], 'val'), false, 'the wire omits the optional value field')
        call('SetClientCustomOptions', raw)
        call('SetClientCustomOptions', { entries: [] })
        const expected = {
            entries: [
                { key: 'OtherOption', val: '' },
                { key: 'MainTaskAllFinishedPopupShown', val: '1' },
                { key: unlock, val: '1' },
                { key: cycle, val: '' },
            ],
        }
        assert.deepEqual(store.load(session.id).state.player.custom_options, expected)
        assert.throws(() => call('SetClientCustomOptions', { entries: [{ val: '1' }] }), /Invalid client custom option/)
        assert.deepEqual(store.load(session.id).state.player.custom_options, expected)
        const before = structuredClone(store.load(session.id)),
            sql = store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
        assert.throws(
            () => call('SetClientCustomOptions', { entries: [{ key: unlock, val: '0' }, { val: 'bad-key' }] }),
            /Invalid client custom option/,
        )
        assert.deepEqual(store.load(session.id), before)
        assert.deepEqual(store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id), sql)
        store.close()
        store = new Store(path.join(dir, 'test.sqlite'))
        game = new Game(protocol, store, tables)
        session = {}
        const packets = call('EnterGame', { open_id: 'custom-options' })
        const callback = packets.find((p) => {
            const entry = protocol.byId.get(p.id)
            return entry?.rsp && protocol.type(entry.rsp).fields.data?.resolvedType?.fields.custom_options
        })
        assert.ok(callback, 'login must include PlayerData')
        assert.deepEqual(
            protocol.decode(protocol.byId.get(callback.id).rsp, callback.payload).data.custom_options,
            expected,
        )
    } finally {
        store.close()
        assert(
            path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep) &&
                path.basename(dir).startsWith('luruka-custom-options-'),
        )
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
