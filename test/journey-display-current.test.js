import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { journeySnapshot } from '../src/journey.js'
import { preparedSystemAccess } from '../src/system-access.js'

test('11880 follows regular stage condition before and after 10600 without granting chapter access', () => {
    const f = achievementFixture('journey-display-current', ':memory:', { storeOptions: { layoutVersion: 5 } })
    const updates = (packets) =>
        packets.filter((p) => p.id === 11880).map((p) => f.protocol.decode('SCJourneySync', p.payload))
    const check = (data, open) => {
        assert.equal(data.proposal_page, !open)
        assert.deepEqual(data.proposal_progress, [{ condition_id: 12042, condition_val: Number(open) }])
        assert.equal(data.journey_group.find((x) => x.group_id === 1).group_is_unlock, true)
        assert.equal(data.journey_group.find((x) => x.group_id === 3).group_is_unlock, false)
        assert.equal(data.journey_task.find((x) => x.task_id === 20001).task_is_unlock, false)
    }
    try {
        assert.equal(preparedSystemAccess(f.tables, f.state(), 57), false)
        check(updates(f.entryPackets)[0], false)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = [{ task_id: 106010, finish_nodes: [168], nodes: [] }]
        })
        const update = () => f.call('SetLanguage', { u32: 2 })
        const before = f.store.load(f.session.id)
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (name, value, ...args) {
                if (name === this.byId.get(11880).rsp && value.proposal_page === false)
                    throw Error('regular stage rollback')
                return encode.call(this, name, value, ...args)
            }
            assert.throws(update, /regular stage rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.store.load(f.session.id), before)
        const packets = update(),
            sync = updates(packets)
        assert.equal(sync.length, 1)
        const unlock = packets.findIndex((p) => p.id === 10600)
        assert(unlock >= 0 && unlock < packets.findIndex((p) => p.id === 11880))
        assert.equal(preparedSystemAccess(f.tables, f.state(), 57), true)
        check(sync[0], true)
        assert.deepEqual(updates(update()), [])
        const s = structuredClone(f.state())
        s.tasks = []
        check(journeySnapshot(f.tables, s, f.game.clock()), true)
    } finally {
        f.store.close()
    }
})

test('11880 preserves condition order, numeric partial progress and target-only reward states', () => {
    const f = achievementFixture('journey-display-facts')
    try {
        const s = structuredClone(f.state())
        s.player.basic_info.lv = 38
        s.journey.tasks[20000] = { complete: true, claimed: true }
        s.taskRecords = [{ task_id: 108016, count: 1 }]
        s.journey.targets[3070016] = { value: 1, complete: true, claimed: false }
        const snapshot = journeySnapshot(f.tables, s, f.game.clock())
        const read = (id) => snapshot.journey_task.find((t) => t.task_id === id)
        assert.deepEqual(snapshot.journey_group.find((g) => g.group_id === 3).group_progress, [
            { condition_id: 12098, condition_val: 1 },
        ])
        assert.deepEqual(read(70016).task_progress, [{ condition_id: 2007, condition_val: 1 }])
        assert.equal(read(70016).task_is_unlock, true)
        assert.equal(read(70016).task_reward_status, 0)
        assert.equal(snapshot.journey_target.find((x) => x.target_id === 3070016).target_reward_status, 1)
        assert.deepEqual(
            read(30007).task_progress.map((x) => x.condition_id),
            [12096, 12096, 2004],
        )
        assert.equal(read(30107).task_progress[1].condition_val, 38)
        assert.equal(read(30107).task_is_unlock, false)
    } finally {
        f.store.close()
    }
})
