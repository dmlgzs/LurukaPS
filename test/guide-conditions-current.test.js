import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'
import { openPageSnapshot } from '../src/open-page-progress.js'

test('9904 records configured pages, 9908 confirms once and 9907/9909 restore guide facts', () => {
    const name = 'guide-open-pages'
    const f = achievementFixture(name, ':memory:', { storeOptions: { layoutVersion: 5 } })
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const page = (id, n = 1) => f.call('ClientBehaviourRecord', { key: 12217, args: [id, n] })
    const login = () => {
        const entry = f.protocol.byId.get(5001)
        return f.game.dispatch({}, { id: entry.id, seq: 1, payload: f.protocol.encode(entry.req, { open_id: name }) })
    }
    try {
        assert.deepEqual(read(f.entryPackets, 9907), [{ u32s: [] }])
        assert.deepEqual(read(f.entryPackets, 9909), [])
        for (const id of [1, 2, 3]) {
            const result = page(id)
            assert.deepEqual(read(result, 9908), [{ u32: id }])
            assert.deepEqual(read(result, 9909), [])
            assert(result.findIndex((p) => p.id === 9908) < result.findIndex((p) => p.id === 9904))
        }
        assert.deepEqual(read(page(1), 9908), [])
        assert.throws(() => page(4, 2), { code: ErrorCode.InvalidArgument })
        assert.throws(() => page(999), { code: ErrorCode.InvalidArgument })
        const encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(9909).rsp) throw Error('guide condition rollback')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => page(5), /guide condition rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state().openPages, [1, 2, 3])
        assert.deepEqual(read(page(5), 9909), [{ u32s: [15095] }])
        assert.deepEqual(read(page(6), 9909), [])
        const give = () =>
            f.store.transact(f.session.id, 0, (s) =>
                grantRewards(f.tables, s, [{ itemtype: 9, itemid: 10037, itemnum: 1 }]),
            )
        give()
        const s = f.state()
        const hero = s.player.heros_info.heros.find((x) => x.type === 1)
        const soul = s.player.soulessence_infos.soulessences.find((x) => x.id === 10037)
        const wear = (guid) => f.call('MoveSoulEssence', { hero_id: hero.guid, guid })
        assert.deepEqual(read(wear(soul.guid), 9909), [{ u32s: [15094] }])
        assert.deepEqual(read(wear(0), 9909), [])
        f.store.flushPending()
        const restored = login()
        assert.deepEqual(read(restored, 9907), [{ u32s: [1, 2, 3, 5, 6] }])
        assert.deepEqual(read(restored, 9909), [{ u32s: [15094, 15095] }])
        assert(restored.findIndex((p) => p.id === 9907) < restored.findIndex((p) => p.id === 9909))
    } finally {
        f.store.close()
    }
})

test('6028 records permanent soul use and old saves require a two-way non-trial binding', () => {
    const f = achievementFixture('guide-quick-soul')
    try {
        f.store.transact(f.session.id, 0, (s) =>
            grantRewards(f.tables, s, [{ itemtype: 9, itemid: 10037, itemnum: 1 }]),
        )
        const s = f.state()
        const hero = s.player.heros_info.heros.find((x) => x.type === 1)
        const soul = s.player.soulessence_infos.soulessences.find((x) => x.id === 10037)
        const request = { hero_guid: hero.guid, soulessence_guid: soul.guid }
        const packets = f.call('QuickWear', request)
        assert.deepEqual(f.protocol.decode(f.protocol.byId.get(9909).rsp, packets.find((p) => p.id === 9909).payload), {
            u32s: [15094],
        })
        assert(!f.call('QuickWear', request).some((p) => p.id === 9909))
        const old = structuredClone(f.state())
        delete old.guideSoulUsed
        const item = old.player.soulessence_infos.soulessences.find((x) => x.guid === soul.guid)
        item.trial = true
        assert.deepEqual(openPageSnapshot(f.tables, structuredClone(old)).conditions, [])
        delete item.trial
        assert.deepEqual(openPageSnapshot(f.tables, structuredClone(old)).conditions, [15094])
        item.wear_hero = '0'
        assert.deepEqual(openPageSnapshot(f.tables, old).conditions, [])
    } finally {
        f.store.close()
    }
})
