import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'

test('10413 LOCAL Kibo draws are independent and only the specified assistant gets the extra bond modifier', () => {
    const f = qualifiedGrowupFixture('growup-bond-local')
    try {
        const system = f.game.activities.growup
        system.trainingBondPolicy = {
            ...system.trainingBondPolicy,
            uniformKiboRange: true,
            targetedBondModifiers: true,
        }
        f.store.transact(f.session.id, 0, (s) => {
            const g = s.activities[60002].growup
            const option = g.train_options.find((row) => row.train_option_id === 1)
            assert.deepEqual(option.assist_char_ids, [200])
            for (const id of [219, 241]) {
                g.assist_chars.push({ assist_char_id: id, bond: 0, is_bond_train: false })
                option.assist_char_ids.push(id)
            }
            for (const id of [20038, 20098])
                g.growup_status.push({
                    status_id: id,
                    cur_duration_time: id === 20038 ? 2 : 999,
                    cur_enable_time: 0,
                    cur_count: 0,
                })
        })
        const draws = [4, 1]
        f.game.rng = (max) => (max === 5 ? draws.shift() : max - 1)
        const frames = f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 1 })
        assert.deepEqual(draws, [])
        const packet = frames.find((p) => p.id === 10422)
        const data = f.protocol.decode(f.protocol.byId.get(10422).rsp, packet.payload)
        // Global +40%, extra +50% for 200. The Kibo bases are 5 and 2.
        const bonds = (rows) => rows.map((r) => [r.assist_char_id, r.bond])
        assert.deepEqual(bonds(data.train_datas), [
            [200, 15],
            [219, 7],
            [241, 2],
        ])
        assert.deepEqual(bonds(f.entry().growup.assist_chars), bonds(data.train_datas))
    } finally {
        f.store.close()
    }
})
