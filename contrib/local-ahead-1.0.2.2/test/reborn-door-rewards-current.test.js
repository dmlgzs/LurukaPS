import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRebornDoorKillRewards } from '../src/reborn-door-rewards.js'
import { ErrorCode } from '../src/error-codes.js'

// Current client pack drop groups expand to material (3) and currency (10)
// leaves only. The kill reward transaction must deliver both, and must still
// reject asset models it cannot deliver (e.g. heroes) or a difficulty drop
// selector when a drop list actually exists.
function context(f, tables = f.tables) {
    return { tables, state: f.state(), now: 1800000000, randomInt: (max) => 0 }
}

function wrapper(f, { pack, dropRows } = {}) {
    const base = f.tables
    return {
        get(name) {
            if (name === 'drop' && dropRows) return dropRows
            return base.get(name)
        },
        find(name, id) {
            if (name === 'enemy_pack' && pack && pack.id === id) return pack
            return base.find(name, id)
        },
    }
}

const row = (dropId, group, type, itemId, amount) => ({
    id: dropId * 100 + group,
    dropId,
    dropGroupId: group,
    tacticsGroup: 0,
    tacticsWeight: 0,
    weight: 100,
    tacticsValue: 0,
    allowanceValue: 0,
    type,
    itemId,
    minValue: amount,
    maxValue: amount,
    param: '',
    splitNum: 1,
})

test('reborn/world kill rewards deliver material and currency leaves from client drop groups', () => {
    const f = petModelFixture('reborn-door-kill-assets-current')
    try {
        const pack = { id: 123456, worldDifDrop: 0, dropId: '999999', levelStepDrop: '' }
        const dropRows = [...f.tables.get('drop'), row(999999, 1, 3, 400001, 2), row(999999, 2, 10, 2, 7)]
        const c = context(f, wrapper(f, { pack, dropRows })),
            gold = c.state.player.basic_info.gold
        const result = grantRebornDoorKillRewards(c, '9001', { pack_id: pack.id, level: 1 }, 1)
        assert.deepEqual(
            result.receipt.rewards.map((r) => [r.itemtype, r.itemid, r.itemnum]),
            [
                [3, 400001, 2],
                [10, 2, 7],
            ],
            'both current leaf kinds are delivered',
        )
        assert.equal(c.state.player.basic_info.gold, gold + 7, 'currency leaf is credited')
        assert.deepEqual(
            result.packet.rewards.rewards.map((r) => r.itemtype),
            [3, 10],
            'the packet carries both leaves',
        )
    } finally {
        f.store.close()
    }
})

test('reborn/world kill rewards still reject undeliverable asset models', () => {
    const f = petModelFixture('reborn-door-kill-assets-reject')
    try {
        const heroPack = { id: 123457, worldDifDrop: 0, dropId: '999998', levelStepDrop: '' }
        const heroDrop = [...f.tables.get('drop'), row(999998, 1, 1, 101010, 1)]
        assert.throws(
            () => grantRebornDoorKillRewards(context(f, wrapper(f, { pack: heroPack, dropRows: heroDrop })), '9002', { pack_id: heroPack.id, level: 1 }, 1),
            (error) => error.code === ErrorCode.FunctionClosed,
            'a hero leaf is not silently dropped',
        )
        const difficultyPack = { id: 123458, worldDifDrop: 1, dropId: '999999', levelStepDrop: '' }
        const dropRows = [...f.tables.get('drop'), row(999999, 1, 3, 400001, 2)]
        assert.throws(
            () => grantRebornDoorKillRewards(context(f, wrapper(f, { pack: difficultyPack, dropRows })), '9003', { pack_id: difficultyPack.id, level: 1 }, 1),
            (error) => error.code === ErrorCode.FunctionClosed,
            'a difficulty drop selector with a real drop list stays closed',
        )
    } finally {
        f.store.close()
    }
})
