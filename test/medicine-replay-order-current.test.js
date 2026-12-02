import test from 'node:test'
import assert from 'node:assert/strict'
import { medicineFixture } from './medicine-fixture.js'
import { registerPersonalBuffSource } from '../src/medicine-state.js'
function consume(cache, packet, kind) {
    const key = (info) => (kind === 'cpp' ? info.buff_id : info.guid)
    if (kind === 'worldIdentity') for (const guid of packet.del_buffs ?? []) cache.delete(guid)
    for (const info of packet.update_buffs ?? []) cache.set(key(info), structuredClone(info))
    if (kind !== 'worldIdentity') for (const guid of packet.del_buffs ?? []) cache.delete(guid)
}

test('real current medicine ready replay preserves the same active GUID in final9131 frames, with first-encode rollback', () => {
    const f = medicineFixture('world-buff-replay-order-20261203')
    try {
        const unrelated = { guid: 0xfffffffe, buff_id: 9401, target_id: f.heroes[2] }
        // Explicit checkpoint of an already-managed unrelated source. It is not
        // claimed as a second current Game medicine/food production request.
        f.store.transact(f.session.id, 0, (state) =>
            registerPersonalBuffSource(state, f.tables, unrelated, 'fixture-external'),
        )
        f.dead(f.heroes[0])
        const usePackets = f.call('UseItem', { itemid: 2020001, num: 1, args: [f.heroes[0]] }),
            useFrames = f.buffs(usePackets),
            update = useFrames.flatMap((r) => r.update_buffs ?? [])[0]
        assert(update && update.buff_id === 7001)
        assert.notEqual(update.guid, unrelated.guid)
        const before = {
            loaded: structuredClone(f.store.load(f.session.id)),
            sql: f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            sequences: f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            pending: f.store.pending.get(f.session.id),
        }
        const encode = f.protocol.encode.bind(f.protocol)
        let codecCount = 0
        f.protocol.encode = (name, value) => {
            if (name.endsWith('CSWordBuffSync') && ++codecCount === 1) throw Error('first replay9131 codec')
            return encode(name, value)
        }
        try {
            assert.throws(() => f.call('MultiCampaignPlayerLoaded'), /first replay9131 codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.equal(codecCount, 1)
        assert.deepEqual(f.store.load(f.session.id), before.loaded)
        assert.deepEqual(
            f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            before.sql,
        )
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), before.sequences)
        assert.strictEqual(f.store.pending.get(f.session.id), before.pending)
        // Consume every final returned9131 frame: Game.dispatch has already run
        // its sync-delta optimization; no helper-only packet list is substituted.
        const packets = f.call('MultiCampaignPlayerLoaded'),
            frames = f.buffs(packets),
            cpp = new Map([[unrelated.buff_id, unrelated]]),
            lua = new Map([[unrelated.guid, unrelated]]),
            world = new Map([[unrelated.guid, unrelated]])
        for (const frame of useFrames) {
            consume(cpp, frame, 'cpp')
            consume(lua, frame, 'lua')
            consume(world, frame, 'worldIdentity')
        }
        const deletion = frames.findIndex((r) => (r.del_buffs ?? []).includes(update.guid)),
            addition = frames.findIndex((r) => (r.update_buffs ?? []).some((u) => u.guid === update.guid))
        for (const frame of frames) {
            consume(cpp, frame, 'cpp')
            consume(lua, frame, 'lua')
            consume(world, frame, 'worldIdentity')
        }
        const current = f.state()
        assert(deletion >= 0 && deletion < addition, 'same GUID deletion frame must precede its update frame')
        assert(frames.every((r) => !(r.del_buffs ?? []).includes(unrelated.guid)))
        assert.deepEqual(lua.get(update.guid), update)
        assert.deepEqual(world.get(update.guid), update)
        assert.deepEqual(cpp.get(update.buff_id), update)
        assert.deepEqual(lua.get(unrelated.guid), unrelated)
        assert.deepEqual(world.get(unrelated.guid), unrelated)
        assert.deepEqual(cpp.get(unrelated.buff_id), unrelated)
        assert.deepEqual(
            current.medicine,
            before.loaded.state.medicine,
            'replay does not alter costs, cooldown or confirmation receipt',
        )
        assert.deepEqual(current.player.sbag_infos, before.loaded.state.player.sbag_infos)
        assert.deepEqual(current.personalBuffSources, before.loaded.state.personalBuffSources)
    } finally {
        f.store.close()
    }
})
