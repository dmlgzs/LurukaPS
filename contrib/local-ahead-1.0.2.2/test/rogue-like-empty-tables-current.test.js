import test from 'node:test'
import assert from 'node:assert/strict'
import { registerRogueLike } from '../src/handlers/rogue-like.js'
import { GameError } from '../src/handlers/common.js'
import { ErrorCode } from '../src/error-codes.js'

// Client 1.0.2.2 ships every rogue_*/newrogue_* table with zero rows (the
// original export and the server copy are both empty). These handlers must
// never crash, divide by zero, loop forever or return a fake success on an
// empty table: every configuration read either resolves nothing and throws a
// client error code, or is a state-only operation that does not need the table.
function harness({ run = null, heroes = [] } = {}) {
    const handlers = new Map()
    registerRogueLike((name, fn) => {
        assert.equal(handlers.has(name), false, `duplicate handler ${name}`)
        handlers.set(name, fn)
    })
    const tables = { get: () => [], find: () => undefined }
    const state = { player: { heros_info: { heros: heroes } }, pets: [] }
    if (run) state.rogueLikeRun = run
    return { handlers, c: { tables, state, now: 1 } }
}

const run = () => ({ version: 1, rogue_id: 1, node_uid: 0, revived: [], selection: [], claimed: [] })

function expectError(handlers, c, name, args, code) {
    const fn = handlers.get(name)
    assert.equal(typeof fn, 'function', `missing handler ${name}`)
    assert.throws(
        () => fn(c, args),
        (err) => {
            assert(err instanceof GameError, `${name} threw ${err?.constructor?.name}: ${err?.message}`)
            assert.equal(typeof err.code, 'number', `${name} has no client error code`)
            if (code !== undefined) assert.equal(err.code, code, `${name} code`)
            return true
        },
        name,
    )
}

test('no active run: empty rogue tables give client error codes, not crashes', () => {
    const { handlers, c } = harness()
    expectError(handlers, c, 'RogueLikeCreateRogue',
        { rogue_id: 1, control: '0', heros: [], force: false }, ErrorCode.RogueActConfNotExit)
    for (const [name, args] of [
        ['RogueLikeEnterRoom', { node_uid: 1 }],
        ['RogueLikeCarpDragonRwdSelectReq', { id: 1, type: 1 }],
        ['RogueLikeShopInfo', { npc_id: 1, npc_guid: 1 }],
        ['RogueLikeShopBuy', { carp_ids: [1] }],
        ['RogueLikeEventSelectReq', { gather_id: 1, event_id: 1 }],
        ['RogueLikeEventTriggerNextReq', { event_id: 1 }],
        ['RogueLikeRewardReq', { reward_type: 1 }],
        ['RogueLikeRewardSingleReq', { reward_id: 1 }],
        ['RogueLikeActivitySkill', { u32: 1 }],
        ['RogueLikeTeamSaveReq', { control: '0', members: [] }],
        ['RogueLikeRefreshSelection', { type: 1, npc_id: 1, npc_guid: 1 }],
        ['RogueLikeDungeonResumeReq', { mode: 1, internal_key: '' }],
        ['RogueBoxGet', { u32: 1 }],
    ]) expectError(handlers, c, name, args)
})

test('active run: every empty configuration read fails with its explicit code', () => {
    const { handlers, c } = harness({ run: run(), heroes: [{ guid: '7' }] })
    expectError(handlers, c, 'RogueLikeEnterRoom', { node_uid: 1 }, ErrorCode.RogueNodeConfNotExit)
    expectError(handlers, c, 'RogueLikeCarpDragonRwdSelectReq', { id: 1, type: 1 }, ErrorCode.RogueActConfNotExit)
    expectError(handlers, c, 'RogueLikeShopInfo', { npc_id: 1, npc_guid: 1 }, ErrorCode.RogueActConfNotExit)
    expectError(handlers, c, 'RogueLikeShopBuy', { carp_ids: [1] }, ErrorCode.RogueActConfNotExit)
    expectError(handlers, c, 'RogueLikeEventSelectReq', { gather_id: 1, event_id: 1 }, ErrorCode.RogueSelectEventNotExist)
    expectError(handlers, c, 'RogueLikeEventTriggerNextReq', { event_id: 1 }, ErrorCode.RogueSelectEventNotExist)
    expectError(handlers, c, 'RogueLikeRewardReq', { reward_type: 1 }, ErrorCode.RogueActConfNotExit)
    expectError(handlers, c, 'RogueLikeRewardSingleReq', { reward_id: 1 }, ErrorCode.RogueActConfNotExit)
    expectError(handlers, c, 'RogueLikeActivitySkill', { u32: 1 }, ErrorCode.RogueActConfNotExit)
    expectError(handlers, c, 'RogueBoxGet', { u32: 1 }, ErrorCode.RogueActConfNotExit)
    // State-only operations stay real without configuration rows.
    assert.doesNotThrow(() => handlers.get('RogueLikeTeamSaveReq')(c, { control: '0', members: [] }))
    assert.doesNotThrow(() => handlers.get('RogueLikeRecoverHeroReq')(c, { hero_guid: '7' }))
    assert.doesNotThrow(() => handlers.get('RogueLikeRefreshSelection')(c, { type: 1, npc_id: 1, npc_guid: 1 }))
})
