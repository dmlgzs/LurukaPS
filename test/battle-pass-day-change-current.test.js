import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { prepareBattlePass } from '../src/battle-pass.js'

for (const [name, request, check] of [
    [
        'one level',
        ['BattlePassGetLevelReward', { level: 1, is_paid: true }],
        (pass) => assert.deepEqual(pass.paid, [1]),
    ],
    [
        'all levels',
        ['BattlePassGetAllLevelReward', {}],
        (pass) =>
            assert.deepEqual(
                [pass.free, pass.paid],
                [
                    [1, 2, 3],
                    [1, 2, 3],
                ],
            ),
    ],
    ['all tasks', ['BattlePassGetAllTaskReward', {}], (pass) => assert(pass.tasks.day.claimed.length > 0)],
])
    test(`the first battle pass request of a new day can claim ${name}`, () => {
        const f = petModelFixture('battle-pass-new-day')
        let now = f.game.clock()
        f.game.clock = () => now
        try {
            f.store.transact(f.session.id, 0, (state) => {
                Object.assign(prepareBattlePass(f.tables, state, now).ledger, { level: 3, pay_state: 2 })
            })
            // No timer tick in between: the request itself opens the new day.
            now += 86400
            f.call(...request)
            const pass = () => prepareBattlePass(f.tables, structuredClone(f.state()), now).ledger
            check(pass())
            const once = pass()
            f.call(...request)
            assert.deepEqual([pass().free, pass().paid], [once.free, once.paid])
        } finally {
            f.store.close()
        }
    })
