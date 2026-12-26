import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { fixture as cultivationFixture } from './cult-archive-fixture.js'
import { heroData } from '../src/player.js'
import { refreshBattleState } from '../src/battle.js'

function checkReturn(f, frames, expected, retired = []) {
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        cut = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 256),
        before = frames.slice(0, cut),
        attrs = before.filter((p) => p.id === 10006).flatMap((p) => decode(p).heros),
        infos = before.filter((p) => p.id === 10009).flatMap((p) => decode(p).infos),
        profile = before
            .filter((p) => p.id === 5008)
            .map(decode)
            .find((v) => v.heros_info?.heros.length)
    assert(cut >= 0, 'actual9503 publishes the world scene')
    assert(
        attrs.some((h) => h.hero_guid === expected.hero.guid),
        'world attributes are available before actor creation',
    )
    assert(profile, 'HeroManager profile cache is primed before CutWorld')
    assert.equal(profile.heros_info.heros.find((h) => h.guid === expected.hero.guid).hero_lv, expected.hero.hero_lv)
    const vital = infos.find((h) => h.uuid === expected.hero.guid)
    assert(vital)
    assert.equal(vital.reason, 0, 'official world return uses ordinary vital reason')
    for (const field of ['hp', 'sp', 'alive_state']) assert.equal(vital[field], expected.vital[field], field)
    assert(!attrs.some((h) => retired.includes(h.hero_guid)), 'retired copies cannot leak into world attributes')
    assert(!profile.heros_info.heros.some((h) => retired.includes(h.guid)))
    assert.equal(
        f.state().player.heros_info.heros.find((h) => h.guid === expected.hero.guid).hero_lv,
        expected.hero.hero_lv,
    )
    const stored = f.state().player.heros_info.battle_infos.find((h) => h.hero_id === expected.hero.guid)
    for (const field of ['hp', 'sp', 'alive_state']) assert.equal(stored[field], expected.vital[field])
}

function expectedHero(f, id) {
    const hero = f.state().player.heros_info.heros.find((h) => (id ? h.guid === id : h.type === 1 && !h.trail))
    return { hero, vital: f.state().player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid) }
}

test('9511 solo exit acknowledges departure before releasing the old map and does not invent a settlement', () => {
    const f = materialServerFixture('solo-material-quit-current', { layoutVersion: 5 })
    const encode = f.protocol.encode
    try {
        f.begin(30101)
        f.advance()
        f.advanceMs(5000)
        const prior = f.state(),
            run = f.run(),
            expected = expectedHero(f)
        const quit = () => f.call('MultiCampaignQuit')
        f.protocol.encode = function (type, data, ...args) {
            if (type === this.byId.get(9103).rsp && data.cmd === 256) throw Error('solo-exit-map')
            return encode.call(this, type, data, ...args)
        }
        assert.throws(quit, /solo-exit-map/)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), prior)
        const frames = quit()
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        const ordered = frames
            .filter((p) => [9605, 9511, 9513, 9103].includes(p.id))
            .map((p) => (p.id === 9103 ? decode(p).cmd : p.id))
        assert.deepEqual(ordered.slice(0, 5), [9605, 9511, 6, 9513, 256])
        const leave = decode(frames.find((p) => p.id === 9103))
        assert.equal(leave.map_id, run.map_id)
        assert.equal(leave.map_info.players[0].player_id, leave.player_id)
        assert.deepEqual(leave.map_info.players[0].move[0].pos, prior.world.pos)
        const idle = f.reply('CurMultiCampaignInfoSync', frames)
        assert.equal(idle.status, 1)
        assert.equal(idle.stage_id, run.entrust_id)
        assert.equal(idle.dungeon_scene_id, run.map_id)
        assert.equal(idle.map_id, 0)
        assert.equal(idle.line_id, 0)
        assert.equal(idle.star, 0)
        assert.equal(idle.end_time, '0')
        assert.equal(idle.clearance_time, '0')
        assert.equal(idle.reward_claimed_num, 0)
        assert.equal(f.state().world.map_id, run.return_world.map_id)
        assert(!f.run())
        assert(!f.state().materialDungeonRecords[30101])
        checkReturn(f, frames, expected)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})

test('9503 solo commission return primes current party profiles and vitals before CutWorld with codec rollback', () => {
    const f = materialServerFixture('dungeon-return-commission-current')
    try {
        const account = f.store.db.prepare('SELECT account_id FROM players').get().account_id
        f.store.transact(account, 0, (s) => {
            s.tasks = []
            s.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 }
            s.entrust.records[3] = {
                entrust_id: 3,
                entrust_star: 3,
                success_time: '1790000000',
                group_id: 1,
                difficulty_id: 0,
                entrust_start_bit: 7,
                first_reward_claimed: true,
            }
        })
        f.call('EnterEntrust', { entrust_id: 4 })
        let restoredId
        f.store.transact(account, 0, (s) => {
            // Trusted legacy home-formation migration checkpoint. worldSync
            // must finish restoring its party before any return projection.
            const restored = heroData(108001, account)
            restored.hero_lv = 35
            restoredId = restored.guid
            s.player.heros_info.heros.push(restored)
            refreshBattleState(f.tables, s)
            s.homeFormationBackup = {
                type: 1,
                cur_group: 2,
                src: 0,
                groups: [
                    { id: 2, control: restored.guid, group_name: '', heros: [{ hero_id: restored.guid, pet_id: '0' }] },
                ],
            }
        })
        const before = structuredClone(f.state()),
            encode = f.protocol.encode,
            sql = () => f.store.db.prepare('SELECT revision,state FROM players').get(),
            oldSql = sql(),
            pending = structuredClone([...f.store.pending]),
            expected = expectedHero(f, restoredId)
        try {
            f.protocol.encode = function (type, value, ...args) {
                if (type === f.protocol.byId.get(5008).rsp && value.heros_info?.heros?.length)
                    throw Error('world-return-profile-codec')
                return encode.call(this, type, value, ...args)
            }
            assert.throws(() => f.call('CampaignQuit'), /world-return-profile-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), oldSql)
            assert.deepEqual([...f.store.pending], pending)
        } finally {
            f.protocol.encode = encode
        }
        checkReturn(f, f.call('CampaignQuit'), expected)
        assert(!f.state().entrust.run)
    } finally {
        f.close()
    }
})

test('9503 cultivation return restores permanent level and energy without copied examination actors in the pre-map snapshots', () => {
    const f = cultivationFixture('dungeon-return-cultivation-current')
    try {
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.activities[60001].growup.cur_growup_trail_stage = 1
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10100101)))
            const main = s.player.heros_info.heros.find((h) => h.type === 1 && !h.trail)
            main.hero_lv = 40
            main.hero_rank = 2
            s.player.heros_info.battle_infos.find((h) => h.hero_id === main.guid).sp = 73
        })
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        const expected = expectedHero(f),
            retired = f.state().cultTrial.heroes.map((h) => h.guid)
        assert(retired.length)
        assert.equal(expected.hero.hero_lv, 40)
        checkReturn(f, f.call('CampaignQuit'), expected, retired)
        assert(!f.state().cultTrial)
        assert(!f.state().player.group_mgrs.some((g) => g.type === 8))
    } finally {
        f.store.close()
    }
})
