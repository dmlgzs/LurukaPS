import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { grantRewards } from '../src/rewards.js'
import { homeMapId } from '../src/home-dorm.js'
import { dormClientValue } from '../src/dorm-client-progress.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'

test('6218 current dorm actions update shared achievement history without a reply or legacy9904 double counting', () => {
    const f = petModelFixture('home-dorm-interact-current'),
        role = 101010,
        item = f.tables.get('home_dorm_item').find((row) => row.heroId === role),
        read = (tokens) => dormClientValue(f.tables, f.state(), tokens)
    let guid
    const encode = f.protocol.encode.bind(f.protocol)
    try {
        assert.equal(item.canRemoveStockings, 1)
        f.store.transact(f.session.id, 0, (s) => {
            grantRewards(f.tables, s, [{ itemtype: 1, itemid: role, itemnum: 1 }])
            guid = s.player.heros_info.heros.find((hero) => hero.conf_id === role).guid
            const spawn = f.tables
                .get('world_borthpos')
                .find((row) => row.cityId === homeMapId(f.tables) && row.mainPoint === 1)
            Object.assign(s.world, f.tables.position(spawn))
            s.home.builds.push({
                guid: 9001,
                build_id: 50011,
                build_type: 5,
                status: 1,
                locate: { block_id: 101, anchor: 7405623, direction: 0 },
            })
            s.home.inventory.push({ build_id: 50011, total_num: 1, used_num: 1, unlock: true })
        })
        f.call('HomeDormCheckIn', { build_guid: 9001, dorm_index: 1, hero_in: guid, hero_out: '0' })
        f.call('HomeDormEnter', { build_guid: 9001, hero_id: guid })
        assert(
            !f.state().home.dorm.back_ground_scene.rewards.some((row) => row.itemid === item.id),
            'catalogue dorm_id does not require buying the exclusive room',
        )
        const interact = (action, dorm_id = item.id) => f.call('HomeDormInteract', { action, dorm_id })
        const before = structuredClone(f.state())
        assert.throws(() => interact(0), /Invalid dorm interaction/)
        assert.throws(() => interact(2, 10400101), /another resident/)
        assert.deepEqual(f.state(), before)
        const packets = interact(1)
        assert(!packets.some((frame) => frame.id === 6218), 'this protocol has no response schema')
        assert.equal(read([15075, 1]), 1)
        interact(2)
        assert.equal(read([15076]), 1)
        const snapshot = structuredClone(f.state())
        f.protocol.encode = (type, value) => {
            if (type === f.protocol.byName.get('CSProtoAchievementSync').rsp) throw Error('dorm6218-sync')
            return encode(type, value)
        }
        assert.throws(() => interact(3), /dorm6218-sync/)
        assert.deepEqual(f.state(), snapshot)
        f.protocol.encode = encode
        const frame = {
                id: 6218,
                seq: 100000,
                payload: f.protocol.encode(f.protocol.byName.get('CSProtoHomeDormInteract').req, {
                    action: 3,
                    dorm_id: item.id,
                }),
            },
            replay = new ReplayWindow()
        const send = () => {
            const cached = replay.find(frame)
            if (cached) return cached
            const out = f.game.dispatch(f.session, frame).map((packet) => encodeFrame(packet, packet.payload))
            replay.save(frame, out)
            return out
        }
        const wire = send()
        assert.deepEqual(send(), wire)
        assert.equal(read([15077, role, 100]), 1)
        f.call('ClientBehaviourRecord', { key: 15077, args: [role, 1] })
        assert.equal(read([15077, role, 100]), 1)
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.dormClientProgress,
            f.state().dormClientProgress,
        )
        f.call('HomeDormQuit')
        const outside = structuredClone(f.state())
        assert.throws(() => interact(2), /no admitted current visit/)
        assert.deepEqual(f.state(), outside)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
