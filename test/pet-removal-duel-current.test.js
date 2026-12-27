import assert from 'node:assert/strict'
import test from 'node:test'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'

test('6512 clears removed instances from 11701 presets and both client caches without moving the other slots', () => {
    const f = petModelFixture('released-duel-member')
    try {
        const [removed, kept] = f.store.transact(f.session.id, 0, (s) =>
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500023, itemnum: 2 }]).map((r) => r.guid),
        )
        f.call('PetLock', { guid: removed, lock_operate: false })
        const group = {
            duel_id: 1002,
            slot: 1,
            hero: f.state().player.heros_info.heros[0].guid,
            pet_guids: [
                { id: '10021', is_trial: true },
                { id: removed },
                { id: kept },
                ...Array.from({ length: 5 }, () => ({ id: '0' })),
            ],
        }
        f.call('KiboDuelGroupChange', { type: 6, group })
        const saved = f.state().kiboDuelGroups[1]
        assert.equal(saved.pet_guids[1].id, removed)
        const expected = structuredClone(saved.pet_guids)
        expected[1] = { id: '0', guid: '0', is_trial: false }
        const release = () => f.call('DelPet', { pet_list: [removed] })
        const before = f.state()
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === this.byId.get(10740).rsp) throw Error('duel-removal-encode')
                return encode.call(this, type, ...args)
            }
            assert.throws(release, /duel-removal-encode/)
            assert.deepEqual(f.state(), before)
        } finally {
            f.protocol.encode = encode
        }
        const frames = release()
        const check = (packets, playerSync) => {
            const read = (id) =>
                packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
            const updates = read(10740)
            assert(updates.at(-1).locked_kibo_duel.includes(1080))
            const row = updates.flatMap((p) => p.groups).find((g) => g.slot === 1)
            assert.deepEqual(row?.pet_guids, expected)
            const arena = read(playerSync)
                .flatMap((p) => (playerSync === 5001 ? p.data.group_mgrs : p.group_mgrs))
                .find((m) => m?.type === 6)
            const data = arena.groups.find((g) => g.id === 1).pet_duel_group_info
            assert.deepEqual(f.protocol.decode('cs.PetDuelGroupInfo', Buffer.from(data, 'base64')).pet_guids, expected)
        }
        assert.deepEqual(f.state().kiboDuelGroups[1].pet_guids, expected)
        check(frames, 5008)
        assert(frames.findIndex((p) => p.id === 10740) < frames.findIndex((p) => p.id === 6512))
        check(f.call('EnterGame', { open_id: f.name }, {}), 5001)
        assert.equal(f.state().kiboDuelGroups[1].hero, saved.hero)
    } finally {
        f.store.close()
    }
})
