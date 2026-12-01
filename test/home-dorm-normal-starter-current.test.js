import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { dormBackground, ensureHomeDormitories } from '../src/home-dorm.js'

test('normal starters acquire dorm styles through rewards while legacy ownership and defaults remain usable', () => {
    const name = 'dorm-normal-starter-current',
        f = achievementFixture(name),
        { tables } = f,
        style = tables.find('home_dorm_item', 10101001),
        owned = (state) => state.home.dorm.back_ground_scene.rewards,
        login = () => {
            const entry = f.protocol.byName.get('CSProtoEnterGame')
            return f.game.dispatch(
                {},
                {
                    id: entry.id,
                    seq: 1,
                    payload: f.protocol.encode(entry.req, { open_id: name, reconnect: true }),
                },
            )
        },
        wire = (packets) => f.protocol.decode('SCHomeSync', packets.find((packet) => packet.id === 6102).payload).dorm
    try {
        assert.equal(f.state().starterProfile.mode, 'normal')
        assert.equal(style.heroId, 101010)
        assert(style.skinBuyWay > 0)
        f.store.transact(f.session.id, 0, (state) => {
            // Use the real character reward producer; the character's source
            // does not independently prove ownership of its separate style.
            grantRewards(tables, state, [{ itemtype: 1, itemid: style.heroId, itemnum: 1 }])
        })
        const packets = login(),
            normal = f.state(),
            hero = normal.player.heros_info.heros.find((row) => row.conf_id === style.heroId)
        assert(!owned(normal).some((item) => item.itemid === style.id))
        assert(!wire(packets).back_ground_scene.rewards.some((item) => item.itemid === style.id))
        assert.equal(dormBackground(tables, normal, hero).itemid, 0)
        assert.throws(() => dormBackground(tables, normal, hero, style.id), /not owned/)

        // Compatibility boundary only: no extra account, scene or story run.
        const legacy = structuredClone(normal)
        delete legacy.starterProfile
        ensureHomeDormitories(tables, legacy)
        assert(owned(legacy).some((item) => item.itemid === style.id && item.itemnum === 1))
        const sandbox = structuredClone(normal)
        sandbox.starterProfile.mode = 'sandbox'
        ensureHomeDormitories(tables, sandbox)
        assert(owned(sandbox).some((item) => item.itemid === style.id && item.itemnum === 1))

        f.store.transact(f.session.id, 0, (state) => {
            grantRewards(tables, state, [{ itemtype: 40, itemid: style.id, itemnum: 1 }])
            ensureHomeDormitories(tables, state)
        })
        const after = wire(login()),
            saved = f.state(),
            savedHero = saved.player.heros_info.heros.find((row) => row.guid === hero.guid)
        assert.deepEqual(owned(saved), [{ itemtype: 40, itemid: style.id, itemnum: 1 }])
        const expectedWire = f.protocol.decode('Rewards', f.protocol.encode('Rewards', { rewards: owned(saved) }))
        assert.deepEqual(after.back_ground_scene, expectedWire)
        assert.equal(dormBackground(tables, saved, savedHero, style.id).itemid, style.id)
        assert.equal(ensureHomeDormitories(tables, saved), false)
        assert.deepEqual(saved.starterProfile, normal.starterProfile)
    } finally {
        f.store.close()
    }
})
