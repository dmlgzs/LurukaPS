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
import { ErrorCode } from '../src/error-codes.js'
import { setPlayerBirthday } from '../src/player-birthday.js'
import { savedRow } from './helpers/committed-player.js'

test('normal birthday starts unset, accepts February29 once and preserves selection through rollback and cold login', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-birthday-current-')),
        file = path.join(dir, 'private.sqlite'),
        account = 'player-birthday-current',
        selected = { month: 2, day: 29 }
    let store,
        game,
        session = {},
        seq = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => 1800000000, starterProfile: 'normal' })
        },
        call = (name, data = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, data) })
        },
        state = () => store.load(session.id).state,
        disk = () => savedRow(store, session.id),
        decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
    try {
        build()
        const login = call('EnterGame', { open_id: account }),
            entry = login.find((p) => p.id === 5001)
        assert.deepEqual(state().player.basic_info.birthday, {})
        assert.deepEqual(
            decode(entry).data.basic_info.birthday,
            {},
            'empty birthday does not hide the entry once its separate system is unlocked',
        )
        assert(state().player.basic_info.lock_system.includes(194))
        const locked = state(),
            lockedSql = disk()
        assert.throws(() => call('ChangeBirthday', selected), { code: ErrorCode.SystemLock })
        assert.deepEqual(state(), locked)
        assert.deepEqual(disk(), lockedSql)
        assert.equal(tables.find('system_unlock', 194).unlockCondi, '12045#106010#176')
        store.transact(session.id, 0, (s) => {
            // Explicit trusted permanent-system-unlock checkpoint. Do not
            // replay the main story or manufacture task-completion callbacks.
            const row = s.systemUnlockProgress
            row.unlocked = [...new Set([...row.unlocked, 194])].sort((a, b) => a - b)
            row.revision++
            s.player.basic_info.lock_system = s.player.basic_info.lock_system.filter((id) => id !== 194)
        })
        const before = state(),
            sql = disk()
        assert.throws(() => call('ChangeBirthday', { month: 2, day: 30 }), { code: ErrorCode.BirthdayDateInvald })
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        const encode = protocol.encode,
            sync = protocol.byName.get('CSProtoSyncPlayerData'),
            cache = session.syncCache,
            cacheImage = structuredClone(cache)
        protocol.encode = function (type, data) {
            if (type === sync.rsp) throw Error('birthday-current-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => call('ChangeBirthday', selected), /birthday-current-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(session.syncCache, cache)
        assert.deepEqual(session.syncCache, cacheImage)
        const packets = call('ChangeBirthday', selected),
            syncIndex = packets.findIndex((p) => p.id === sync.id),
            ack = packets.findIndex((p) => p.id === 6140)
        assert(syncIndex >= 0 && syncIndex < ack)
        assert.deepEqual(decode(packets[syncIndex]).basic_info.birthday, { ...selected, show: false })
        assert.deepEqual(state().player.basic_info.birthday, selected)
        assert.equal(state().player.basic_info.gold, before.player.basic_info.gold)
        assert.deepEqual(state().player.sbag_infos, before.player.sbag_infos)
        call('ChangeBirthday', selected)
        const chosen = state(),
            chosenSql = disk()
        assert.throws(() => call('ChangeBirthday', { month: 3, day: 1 }), { code: ErrorCode.BirthdayNotChange })
        assert.deepEqual(state(), chosen)
        assert.deepEqual(disk(), chosenSql)
        store.close()
        store = null
        session = {}
        build()
        const reloaded = call('EnterGame', { open_id: account })
        assert.deepEqual(decode(reloaded.find((p) => p.id === 5001)).data.basic_info.birthday, {
            ...selected,
            show: false,
        })
        assert.deepEqual(state().player.basic_info.birthday, selected)
        assert.deepEqual(JSON.parse(disk().state).player.basic_info.birthday, selected)
        const legacy = structuredClone(state())
        delete legacy.starterProfile
        legacy.player.basic_info.birthday = { month: 1, day: 1 }
        assert.throws(() => setPlayerBirthday(legacy, selected), { code: ErrorCode.BirthdayNotChange })
        assert.deepEqual(
            legacy.player.basic_info.birthday,
            { month: 1, day: 1 },
            'never infer whether January1 was a default or a user selection',
        )
    } finally {
        store?.close()
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
