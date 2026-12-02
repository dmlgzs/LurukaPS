import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

test('current world book pickup uses configured9133 type28 reward, synchronizes before callback and preserves read state on retry and login', () => {
    const f = petModelFixture('world-book-pickup-current'),
        catalog = new WorldObjectCatalog(f.tables),
        source = catalog.object(100, 903459),
        book = 10015,
        packet = f.game.packet,
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        request = {
            objs: [
                {
                    obj: { obj_id: source.row.id, complete: true, state_data: {}, pos: source.pos },
                    pos: source.pos,
                    interact_id: 4150,
                    interact_type: 0,
                },
            ],
        }
    try {
        assert.equal(f.protocol.byId.has(11026), false)
        assert.equal(f.tables.find('world_interact', 4150).interactAction, 30)
        assert.equal(source.row.statusReward, '110015')
        assert(f.tables.get('drop').some((r) => r.dropId === 110015 && r.type === 28 && r.itemId === book))
        f.store.transact(f.session.id, 0, (s) => {
            // Isolated scene-position checkpoint, not a full tutorial replay.
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = source.pos
        })
        assert.equal(f.state().readingBooks?.[book], undefined)
        const before = structuredClone(f.state())
        let intercepted = false
        f.game.packet = function (name, value, ...args) {
            if (name === 'CSProtoReadHandbookInfoSync') {
                intercepted = true
                throw Error('world book sync codec')
            }
            return packet.call(this, name, value, ...args)
        }
        assert.throws(() => f.call('WorldObjInteract', request), /world book sync codec/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        f.game.packet = packet
        const frames = f.call('WorldObjInteract', request),
            ack = frames.find((p) => p.id === 9133),
            sync = frames.find((p) => p.id === 11025),
            achievement = frames.find((p) => p.id === 9900)
        assert(sync && frames.indexOf(sync) < frames.indexOf(ack))
        assert.deepEqual(decode(ack).objs[0].rewards.rewards, [
            {
                itemtype: 28,
                itemid: book,
                itemnum: 1,
                display_items: [],
                ext_context: [],
                exts: [],
                varitems: [],
            },
        ])
        assert.equal(decode(sync).infos.find((r) => r.book_id === book).book_state, 0)
        assert.deepEqual(f.state().readingBooks[book], { book_id: book, book_state: 0 })
        const goal = decode(achievement).achievements.find((r) => r.id === 1040001)
        assert.deepEqual(goal.count, [1])
        assert(BigInt(goal.finish_time) > 0n)
        const read = f.call('ReadHandbookRead', { book_id: [book] })
        assert.equal(f.state().readingBooks[book].book_state, 1)
        assert(read.findIndex((p) => p.id === 11025) < read.findIndex((p) => p.id === 11027))
        const retry = f.call('WorldObjInteract', request)
        assert.deepEqual(decode(retry.find((p) => p.id === 9133)).objs[0].rewards.rewards, [])
        assert(!retry.some((p) => p.id === 11025))
        assert.equal(f.state().readingBooks[book].book_state, 1)
        f.store.flushPending()
        const saved = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        )
        assert.equal(saved.readingBooks[book].book_state, 1)
        assert.equal(saved.worldObjects['100:903459'].complete, true)
        const login = f.call('EnterGame', { open_id: 'world-book-pickup-current' }, {}),
            restored = decode(login.find((p) => p.id === 11025))
        assert.equal(restored.infos.find((r) => r.book_id === book).book_state, 1)
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
