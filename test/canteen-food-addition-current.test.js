// Portable final-project test. Copy with the selected policy and achievement
// consumer hunk into LurukaPS/test before running; pending is not acceptance.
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
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'
import {
    CanteenFoodCountScope,
    canteenFoodAdditionFacts,
    canteenFoodAdditionCount,
} from '../src/canteen-food-additions.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'
import policy from '../configs/canteen-food-count-policy.json' with { type: 'json' }

test('current6540 successful item additions commit only selected15013 scope with transfer rollback, replay and cold persistence', () => {
    assert(
        policy.enabled && policy.approved && Object.values(CanteenFoodCountScope).includes(policy.scope),
        'Scope is still pending: do not treat this candidate as accepted or choose the policy inside the test',
    )
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canteen-food-additions-')),
        file = path.join(directory, 'test.sqlite'),
        meal = 9000101,
        raw = 306000,
        id = 2060002,
        buildGuid = 19,
        account = 'canteen-food-additions-current',
        item = (itemid, itemnum) => ({ itemtype: 3, itemid, itemnum }),
        baseFood = { pets: [], foods: [item(raw, 7)], food_value: 7, food_extra_ids: [], food_extra_values: [] }
    let store = new Store(file),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        seq = 1,
        storeClosed = false
    const frame = (name, request = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
            }
        },
        call = (name, request) => game.dispatch(session, frame(name, request)),
        state = () => store.load(session.id).state,
        snapshot = () => ({
            state: store.load(session.id),
            sql: store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        }),
        count = (scope) => canteenFoodAdditionCount(state(), scope),
        operate = (type, items) => call('AddPetFood', { build_guid: buildGuid, operate_type: type, items }),
        bag = (itemid) =>
            state()
                .player.sbag_infos.items.filter((r) => r.itemid === itemid)
                .reduce((n, r) => n + r.itemnum, 0)
    try {
        assert.equal(achievementCatalogue(tables).rules.get(id).supported, true)
        call('EnterGame', { open_id: account })
        store.transact(session.id, 0, (s) => {
            s.world.map_id = Number(tables.get('game').find((r) => r.title === 'HOME_ID').value)
            assert(!s.home.builds.some((r) => r.guid === buildGuid))
            // Legal isolated placed-building/stock checkpoint, not a false
            // claim of replaying construction or seven earlier additions.
            s.home.builds.push({
                guid: buildGuid,
                build_id: 10011,
                build_type: 6,
                status: 1,
                locate: { block_id: 101, anchor: 7536681, direction: 0 },
                pet_canteen: structuredClone(baseFood),
            })
            const saved = s.home.inventory.find((r) => r.build_id === 10011)
            if (saved) {
                saved.total_num = (saved.total_num ?? 0) + 1
                saved.used_num = (saved.used_num ?? 0) + 1
            } else s.home.inventory.push({ build_id: 10011, total_num: 1, used_num: 1, unlock: true })
            grantRewards(tables, s, [item(meal, 60), item(raw, 6)])
        })
        session = {}
        call('EnterGame', { open_id: account })
        assert.equal(count(CanteenFoodCountScope.all), 0)
        assert.equal(count(CanteenFoodCountScope.cooking), 0)
        assert(!state().achievements.entries[id]?.finishTime, 'old stock/inventory is not an addition history')
        const request = {
                build_guid: buildGuid,
                operate_type: 1,
                items: [item(meal, 20), item(meal, 29), item(raw, 2)],
            },
            before = snapshot(),
            encode = protocol.encode.bind(protocol)
        let injected = false
        protocol.encode = (name, value) => {
            if (name === protocol.byName.get('CSProtoHomeSync').rsp) {
                injected = true
                throw Error('canteen addition HomeSync codec')
            }
            return encode(name, value)
        }
        try {
            assert.throws(() => call('AddPetFood', request), /canteen addition HomeSync codec/)
        } finally {
            protocol.encode = encode
        }
        assert(injected)
        assert.deepEqual(
            snapshot(),
            before,
            'failed transfer/sync does not leave inventory, stock, history, achievement or SQL partial changes',
        )
        const packet = frame('AddPetFood', request),
            cache = new ReplayWindow()
        let response
        const send = () => {
            const prior = cache.find(packet)
            if (prior) return prior
            response = game.dispatch(session, packet)
            const wire = response.map((p) => encodeFrame(p, p.payload))
            cache.save(packet, wire)
            return wire
        }
        const wire = send()
        assert.deepEqual(send(), wire)
        assert.equal(bag(meal), 11)
        assert.equal(bag(raw), 4)
        assert.equal(count(CanteenFoodCountScope.all), 51)
        assert.equal(count(CanteenFoodCountScope.cooking), 49)
        assert.deepEqual(canteenFoodAdditionFacts(state()).byItem[String(raw)], { added: 2, cookingAdded: 0 })
        assert.equal(canteenFoodAdditionFacts(state()).revision, 1, 'same transport replay is not another transfer')
        const expected = policy.scope === CanteenFoodCountScope.all ? 50 : 49,
            entry = state().achievements.entries[id],
            sync = protocol.byName.get('CSProtoAchievementSync'),
            notice = response.filter((p) => p.id === sync.id).map((p) => protocol.decode(sync.rsp, p.payload))
        assert.equal(entry.value, expected)
        assert(notice.some((n) => n.achievements.some((r) => r.achievement_id === id && r.count[0] === expected)))
        const facts = structuredClone(canteenFoodAdditionFacts(state()))
        operate(0, [item(raw, 1)])
        assert.deepEqual(canteenFoodAdditionFacts(state()), facts, 'withdrawal is not a negative historical addition')
        operate(1, [item(meal, 1)])
        assert.equal(count(CanteenFoodCountScope.all), 52)
        assert.equal(count(CanteenFoodCountScope.cooking), 50)
        assert.equal(state().achievements.entries[id].value, 50)
        assert(state().achievements.entries[id].finishTime > 0)
        const completed = structuredClone(state().achievements.entries[id])
        operate(1, [item(meal, 1)])
        assert.equal(count(CanteenFoodCountScope.all), 53)
        assert.equal(count(CanteenFoodCountScope.cooking), 51)
        assert.equal(
            canteenFoodAdditionFacts(state()).revision,
            3,
            'a new sequence with a new real transfer is not a replay merely because its body matches',
        )
        assert.deepEqual(state().achievements.entries[id], completed)
        const finalFacts = structuredClone(canteenFoodAdditionFacts(state())),
            finalEntry = structuredClone(state().achievements.entries[id])
        store.close()
        storeClosed = true
        store = new Store(file)
        storeClosed = false
        game = new Game(protocol, store, tables, { clock: () => 1800000010 })
        session = {}
        call('EnterGame', { open_id: account })
        assert.deepEqual(canteenFoodAdditionFacts(state()), finalFacts)
        assert.deepEqual(state().achievements.entries[id], finalEntry)
    } finally {
        if (!storeClosed) store.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
