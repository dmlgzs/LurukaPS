import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { technologyLinkPower, syncLinkPower, syncCurrencyMirrors } from '../src/currency.js'
import { queryDraft } from '../src/query-draft.js'
const setup = () => {
    const f = petModelFixture('link-power-current')
    return { ...f, call: (who, name, request) => f.call(name, request, who) }
}
const currency = (s, id) => s.player.attr_infos.attrs.find((a) => a.attr_id === id)?.attr_val
const containsLinkReward = (value) =>
    value &&
    typeof value === 'object' &&
    ((value.itemtype === 10 && value.itemid === 22) || Object.values(value).some(containsLinkReward))

test('stable currency domains remain borrowed and a genuine level change detaches only its write', () => {
    const f = setup()
    try {
        const base = f.state()
        syncLinkPower(f.tables, base)
        syncCurrencyMirrors(base.player)
        const before = structuredClone(base)
        const draft = queryDraft(base, false, true)
        assert.equal(syncLinkPower(f.tables, draft.state), false)
        assert.equal(syncCurrencyMirrors(draft.state.player), false)
        assert(Object.getOwnPropertyDescriptor(draft.state.player, 'attr_infos').get)
        assert(Object.getOwnPropertyDescriptor(draft.state.player, 'basic_info').get)
        assert(draft.borrowed('linkPowerLedger'))
        draft.state.player.basic_info.lv++
        syncLinkPower(f.tables, draft.state)
        const expected = structuredClone(base)
        expected.player.basic_info.lv++
        syncLinkPower(f.tables, expected)
        assert.deepEqual(JSON.parse(JSON.stringify(draft.projection())), expected)
        assert.deepEqual(base, before)
    } finally {
        f.store.close()
    }
})

test('link power includes the current initial base and level rewards on creation, legacy login and GM level changes both ways', () => {
    const f = setup()
    try {
        assert.equal(currency(f.state(), 22), '20')
        f.store.transact(f.session.id, 0, (s) => {
            delete s.linkPowerLedger
            s.player.basic_info.lv = 50
            s.player.attr_infos.attrs.find((a) => a.attr_id === 22).attr_val = '10'
        })
        const login = f.call({}, 'EnterGame', { open_id: 'link-power-current' }).find((p) => p.id === 5001)
        assert.equal(currency(f.state(), 22), '73')
        assert.equal(
            f.protocol.decode('SCEnterGame', login.payload).data.attr_infos.attrs.find((a) => a.attr_id === 22)
                .attr_val,
            '73',
        )
        const checkLevel = (level, expectedPower) => {
            const packets = f.call(f.session, 'GMCommand', modelCommand('level', [level])),
                sync = packets.find((p) => p.id === f.protocol.byName.get('CSProtoSyncPlayerData').id),
                wire = f.protocol.decode('PlayerData', sync.payload)
            assert.equal(currency(f.state(), 22), String(expectedPower))
            assert.equal(wire.basic_info.lv, level)
            assert.equal(wire.attr_infos.attrs.find((a) => a.attr_id === 22).attr_val, String(expectedPower))
        }
        checkLevel(60, 79)
        checkLevel(8, 27)
    } finally {
        f.store.close()
    }
})

test('normal multi-level experience keeps the table-derived power without reward entries', () => {
    const f = setup()
    try {
        f.call(f.session, 'GMCommand', modelCommand('level', [16]))
        let granted
        f.store.transact(f.session.id, 0, (s) => {
            const exp = f.tables
                .get('player_level')
                .filter((row) => row.id >= 16 && row.id < 20)
                .reduce((n, row) => n + row.exp, 0)
            granted = grantRewards(f.tables, s, [
                { itemtype: 10, itemid: 10, itemnum: exp },
                { itemtype: 10, itemid: 2, itemnum: 17 },
            ])
        })
        assert.equal(f.state().player.basic_info.lv, 20)
        assert.equal(f.state().player.basic_info.exp, 0)
        assert.equal(currency(f.state(), 22), '41')
        assert.equal(f.state().player.basic_info.gold, 17)
        assert.deepEqual(
            granted.map((r) => [r.itemtype, r.itemid]),
            [
                [10, 10],
                [10, 2],
            ],
        )
    } finally {
        f.store.close()
    }
})

test('current task experience synchronizes link power before its reply without a link-power reward popup', () => {
    const f = setup()
    try {
        const graph = new TaskGraphs(f.tables).get(106009),
            rewards = parseRewards(f.tables.find('task', 106009).taskReward)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = [
                {
                    task_id: 106009,
                    nodes: [makeNode(graph, graph.end, s)],
                    finish_nodes: [graph.start],
                    reward_nodes: [],
                },
            ]
            s.taskRecords = [
                { task_id: 106001, count: 1, time: 1 },
                { task_id: 106002, count: 1, time: 1 },
            ]
        })
        const packets = f.call(f.session, 'TaskFinish', { u32: 106009 }),
            sync = packets.find((p) => p.id === f.protocol.byName.get('CSProtoSyncPlayerData').id),
            reply = packets.find((p) => p.id === 9852)
        assert(sync && reply && packets.indexOf(sync) < packets.indexOf(reply))
        const wire = f.protocol.decode('PlayerData', sync.payload)
        assert.equal(wire.basic_info.lv, 3)
        assert.equal(wire.basic_info.exp, 200)
        assert.equal(currency(f.state(), 22), '22')
        assert.equal(wire.attr_infos.attrs.find((a) => a.attr_id === 22).attr_val, '22')
        for (const id of [1, 2])
            assert.equal(
                currency(f.state(), id),
                String(rewards.find((r) => r.itemtype === 10 && r.itemid === id).itemnum),
            )
        for (const packet of packets)
            assert(!containsLinkReward(f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload)))
    } finally {
        f.store.close()
    }
})

test('learning a real link-power technology adds its table bonus once and retains it across GM level changes and login', () => {
    const f = setup()
    try {
        f.call(f.session, 'GMCommand', modelCommand('level', [50]))
        assert.equal(currency(f.state(), 22), '73')
        const packets = f.call(f.session, 'HomeTechnologyLevelUp', { type: 3, subType: 30118 }),
            sync = packets.find((p) => p.id === f.protocol.byName.get('CSProtoSyncPlayerData').id),
            wire = f.protocol.decode('PlayerData', sync.payload)
        assert.equal(f.state().home.technology.levels[30118].level, 1)
        assert.equal(currency(f.state(), 22), '81')
        assert.equal(wire.attr_infos.attrs.find((a) => a.attr_id === 22).attr_val, '81')
        for (const packet of packets)
            assert(!containsLinkReward(f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload)))
        f.call(f.session, 'HomeTechnologyTypeInfo', { type: 3 })
        assert.equal(currency(f.state(), 22), '81')
        f.call(f.session, 'GMCommand', modelCommand('level', [60]))
        assert.equal(currency(f.state(), 22), '87')
        const login = f.call({}, 'EnterGame', { open_id: 'link-power-current' }).find((p) => p.id === 5001)
        assert.equal(
            f.protocol.decode('SCEnterGame', login.payload).data.attr_infos.attrs.find((a) => a.attr_id === 22)
                .attr_val,
            '87',
        )
        // Aggregation-only fixture, not an assertion that these nodes can all
        // be learned without satisfying their actual prerequisites.
        const levels = Object.fromEntries([30118, 30117, 30116, 30119, 30068].map((id) => [id, { level: 1 }]))
        assert.equal(technologyLinkPower(f.tables, { home: { technology: { levels } } }), 32)
    } finally {
        f.store.close()
    }
})

test('other link-power rewards accumulate independently and survive experience, technology, GM changes and reconnect', () => {
    const f = setup()
    try {
        f.call(f.session, 'GMCommand', modelCommand('level', [16]))
        const packets = f.call(f.session, 'GMCommand', modelCommand('give', [10, 22, 7]))
        assert.equal(currency(f.state(), 22), '42')
        assert.equal(f.state().linkPowerLedger.extraTotal, '7')
        for (const packet of packets)
            assert(!containsLinkReward(f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload)))
        f.store.transact(f.session.id, 0, (s) => {
            const exp = f.tables
                    .get('player_level')
                    .filter((row) => row.id >= 16 && row.id < 20)
                    .reduce((n, row) => n + row.exp, 0),
                rewards = grantRewards(f.tables, s, [{ itemtype: 10, itemid: 10, itemnum: exp }])
            assert(!containsLinkReward(rewards))
            assert.deepEqual(grantRewards(f.tables, s, [{ itemtype: 10, itemid: 22, itemnum: 3 }]), [])
        })
        assert.equal(currency(f.state(), 22), '51')
        assert.equal(f.state().linkPowerLedger.extraTotal, '10')
        f.call(f.session, 'HomeTechnologyLevelUp', { type: 3, subType: 30118 })
        assert.equal(currency(f.state(), 22), '59')
        f.call(f.session, 'GMCommand', modelCommand('level', [50]))
        assert.equal(currency(f.state(), 22), '91')
        const login = f.call({}, 'EnterGame', { open_id: 'link-power-current' }).find((p) => p.id === 5001)
        assert.equal(
            f.protocol.decode('SCEnterGame', login.payload).data.attr_infos.attrs.find((a) => a.attr_id === 22)
                .attr_val,
            '91',
        )
        f.store.transact(f.session.id, 0, (s) => {
            assert.equal(syncLinkPower(f.tables, s), false)
            assert.equal(syncLinkPower(f.tables, s), false)
        })
        assert.equal(f.state().linkPowerLedger.extraTotal, '10')
    } finally {
        f.store.close()
    }
})

// Current unversioned50 base73 + surplus12 =85; known v1 migration is
// separately covered by link-power-base-current without discarding its ledger.
test('legacy surplus is imported once as an independent credit instead of being absorbed by future levels', () => {
    const f = setup()
    try {
        f.store.transact(f.session.id, 0, (s) => {
            delete s.linkPowerLedger
            s.player.basic_info.lv = 50
            s.player.attr_infos.attrs.find((a) => a.attr_id === 22).attr_val = '85'
        })
        f.call({}, 'EnterGame', { open_id: 'link-power-current' })
        assert.equal(currency(f.state(), 22), '85')
        assert.equal(f.state().linkPowerLedger.extraTotal, '12')
        assert.equal(f.state().linkPowerLedger.legacyBalance, '85')
        f.call(f.session, 'GMCommand', modelCommand('level', [60]))
        assert.equal(currency(f.state(), 22), '91')
        f.call({}, 'EnterGame', { open_id: 'link-power-current' })
        assert.equal(currency(f.state(), 22), '91')
        assert.equal(f.state().linkPowerLedger.extraTotal, '12')
    } finally {
        f.store.close()
    }
})
