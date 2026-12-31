import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'
import { permanentModel, permanentState } from '../src/growup-permanent.js'
import { ErrorCode } from '../src/error-codes.js'

test('10426 replaces the captured roster, 10421 merges validated levels and 10420 charges only the next upgrade', (t) => {
    const f = petModelFixture('permanent-import')
    t.after(() => f.store.close())
    const { game, protocol, tables, store } = f,
        activity_id = 60002
    const frames = f.entryPackets.filter((p) => ![10421, 10426].includes(p.id))
    const roster = (ids) => game.packet(10426, { activity_id, excultivation_assist_chars: ids })
    const levels = (datas) => game.packet(10421, { data: [{ activity_id, datas }] })
    frames.push(
        roster([219]),
        roster([200, 210, 210, 100]),
        levels([
            { type: 15, level: 2 },
            { type: 11, level: 1 },
        ]),
        levels([{ type: 5, level: 100 }]),
    )
    const openId = 'permanent-copy',
        capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    const { state, uid, skipped } = captureState({ game, tables, capture, openId, now: game.clock() })
    assert(skipped.some((text) => text.includes('益友 100')))
    assert(skipped.some((text) => text.includes('培养等级 11')))
    assert(skipped.some((text) => text.includes('培养等级 5')))
    const baseline = state.activities[activity_id].growupPermanent
    assert.deepEqual(baseline.unlocked, [200, 210])
    assert.equal(baseline.levels[15], 2)
    assert.equal(baseline.levels[11], undefined)
    assert.deepEqual(baseline.endings, {})
    assert.deepEqual(baseline.upgrades, {})
    let session = {}
    store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const call = (name, r) => f.call(name, r, session)
    const login = call('EnterGame', { open_id: openId })
    const read = (ps, id) =>
        ps.filter((p) => p.id === id).map((p) => protocol.decode(protocol.byId.get(id).rsp, p.payload))
    assert.deepEqual(
        read(login, 10426).find((row) => row.activity_id === activity_id).excultivation_assist_chars,
        [200, 210],
    )
    const level = (ps) =>
        read(ps, 10421)
            .flatMap((p) => p.data)
            .find((row) => row.activity_id === activity_id)
            .datas.find((row) => row.type === 15).level
    assert.equal(level(login), 2)
    const current = () => store.load(session.id).state
    const stock = () => Number(current().player.attr_infos.attrs.find((x) => x.attr_id === 1004)?.attr_val ?? 0)
    assert.equal(stock(), 0)
    store.transact(session.id, 0, (s) => {
        s.player.basic_info.lv = 40
        for (const task_id of [106010, 102035, 900001])
            if (!s.taskRecords.some((row) => row.task_id === task_id))
                s.taskRecords.push({ task_id, count: 1, time: game.clock() })
        game.systemUnlocks.prepare(s)
        const attrs = s.player.attr_infos.attrs
        s.player.attr_infos.attrs = [...attrs.filter((x) => x.attr_id !== 1004), { attr_id: 1004, attr_val: '100' }]
    })
    const request = { activity_id, type: 15 }
    const upgrade = () => call('ActivityGrowUpExcultivationReq', request)
    const encode = protocol.encode
    protocol.encode = function (type, ...args) {
        if (type === protocol.byId.get(10421).rsp) throw Error('level-sync')
        return encode.call(this, type, ...args)
    }
    try {
        assert.throws(upgrade, /level-sync/)
    } finally {
        protocol.encode = encode
    }
    assert.equal(stock(), 100)
    const model = permanentModel(game.activities.growup, activity_id)
    assert.equal(level(upgrade()), 3)
    assert.equal(stock(), 100 - model.groups.get(15).rows.get(3).cost[2])
    const entry = () => current().activities[activity_id]
    const ledger = permanentState(game.activities.growup, entry(), activity_id, session.id)
    assert.deepEqual(
        Object.values(ledger.upgrades).map((row) => [row.from, row.to]),
        [[2, 3]],
    )
    assert.equal(ledger.base_levels[15], 2)
    session = {}
    assert.equal(level(call('EnterGame', { open_id: openId })), 3)
    call('ActivityGrowUpStartSelectReq', { activity_id, starting_id: 201, select_assist_char_ids: [] })
    assert.equal(entry().growupRuntime.initialPerks.rows.find((r) => r.type === 15).level, 3)
    assert.equal(entry().growupRuntime.initialPerks.bonds[210], 9)
    const bad = structuredClone(entry())
    bad.growupPermanent.base_levels[15] = 3
    assert.throws(() => permanentState(game.activities.growup, bad, activity_id, session.id), {
        code: ErrorCode.GameConfig,
    })
})
