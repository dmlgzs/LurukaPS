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
import { addItems } from '../src/inventory.js'
import { achievementCatalogue } from '../src/achievements.js'
import { savedRow } from './helpers/committed-player.js'

test('current9149 completes only its regional level5 achievement with atomic9900 and persistent single claim', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'astraxiom-level-achievement-')),
        file = path.join(directory, 'private.sqlite'),
        account = 'astraxiom-level-achievement',
        id = 3010007,
        other = 3010008,
        clock = 1800000000
    let store,
        game,
        session = {},
        seq = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => clock })
        },
        call = (name, data = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
        },
        state = () => store.load(session.id).state,
        disk = () => savedRow(store, session.id),
        saved = (key = id) => state().achievements.entries[key],
        count = () =>
            state()
                .player.sbag_infos.items.filter((r) => r.itemid === 100013)
                .reduce((n, r) => n + r.itemnum, 0)
    try {
        build()
        const login = call('EnterGame', { open_id: account })
        const initial = protocol.decode(protocol.byId.get(9900).rsp, login.find((p) => p.id === 9900).payload)
        const model = achievementCatalogue(tables),
            row = model.byId.get(id),
            stages = tables
                .get('explore_oculus')
                .filter((r) => r.regionid === 100)
                .sort((a, b) => a.lv - b.lv),
            submitted = stages.slice(0, 4).reduce((n, r) => n + r.oculusnum, 0),
            required = stages[4].oculusnum
        assert.equal(row.finishCondition, '16042#100#5')
        assert.equal(model.byId.get(other).finishCondition, '16042#101#5')
        assert.equal(model.rules.get(id).supported, true)
        assert.equal(model.rules.get(other).supported, true)
        for (const key of [id, other]) assert.deepEqual(initial.achievements.find((r) => r.id === key).count, [0])
        store.transact(session.id, 0, (s) => {
            // Trusted prior submitted-stage checkpoint, not a four-stage
            // replay or a claim that inventory alone proves collection level.
            s.astraxiom = { version: 1, regions: { 100: { submitted_count: submitted, claimed_stage: 4 } } }
            addItems(s, [{ itemid: 100013, itemnum: required }])
            s.achievements.entries[id] = { value: 5, finishTime: 0, claimed: false }
        })
        store.close()
        store = null
        session = {}
        build()
        call('EnterGame', { open_id: account })
        assert.equal(saved().value, 4, 'unfinished stale progress follows the actual claimed stage')
        assert.equal(saved().finishTime, 0)
        assert.equal(count(), required, 'owning enough material has not reached level5')
        const before = state(),
            sql = disk(),
            cache = session.syncCache,
            cacheImage = structuredClone(cache),
            encode = protocol.encode,
            sync = protocol.byName.get('CSProtoAchievementSync')
        protocol.encode = function (type, data) {
            if (type === sync.rsp) throw Error('astraxiom-achievement-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => call('OculusSubmit', { area_id: 100, count: required }), /astraxiom-achievement-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(session.syncCache, cache)
        assert.deepEqual(session.syncCache, cacheImage)
        const packets = call('OculusSubmit', { area_id: 100, count: required }),
            index = packets.findIndex((p) => p.id === sync.id),
            callback = packets.findIndex((p) => p.id === protocol.byName.get('CSProtoOculusSubmit').id),
            result = protocol.decode(sync.rsp, packets[index].payload).achievements.find((r) => r.achievement_id === id)
        assert(index >= 0 && callback > index, 'achievement sync precedes submit callback')
        assert.equal(result.count[0], 5)
        assert.equal(result.finish_time, String(clock))
        assert.equal(saved().finishTime, clock)
        assert.equal(saved(other), undefined, 'another region is not credited')
        assert.equal(count(), 0)
        assert.deepEqual(state().astraxiom.regions[100], { submitted_count: submitted + required, claimed_stage: 5 })
        call('AchievementReward', { u32: id })
        assert.equal(saved().claimed, true)
        const claimed = structuredClone(state()),
            claimedDisk = disk()
        call('AchievementReward', { u32: id })
        assert.deepEqual(saved(), claimed.achievements.entries[id])
        assert.deepEqual(state().player, claimed.player, 'duplicate empty-reward claim does not manufacture assets')
        store.close()
        store = null
        session = {}
        build()
        call('EnterGame', { open_id: account })
        assert.deepEqual(saved(), claimed.achievements.entries[id])
        assert.equal(saved(other), undefined)
        assert.equal(JSON.parse(claimedDisk.state).achievements.entries[id].claimed, true)
    } finally {
        store?.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
