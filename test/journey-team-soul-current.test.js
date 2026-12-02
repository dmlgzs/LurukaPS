import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { mainHeroConfigId } from '../src/main-hero.js'
import { permanentHeroFavorRecords } from '../src/hero-favor-ownership.js'
import { journeyModel } from '../src/journey.js'
import { journeyTeamSoulRule, journeyTeamSoulValue, journeyTeamSoulSignature } from '../src/journey-soul-wear.js'

test('current team soul journey counts three distinct active bidirectional owners, not equipped bench heroes, and rolls back formation publication', () => {
    const f = petModelFixture('journey-team-soul-current')
    let peer = f.session
    const call = (name, data = {}) => f.call(name, data, peer),
        state = f.state,
        raw = (s = state()) => journeyTeamSoulValue(f.tables, s, [15038, 0, 0, 3]),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        assert.equal(journeyModel(f.tables).byTarget.get(4050101).supported, true)
        for (const tokens of [
            [15038, 1, 0, 3],
            [15038, 0, 1, 3],
            [15038, 0, 0, 0],
        ])
            assert.equal(journeyTeamSoulRule(f.tables, tokens), false)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
            s.player.basic_info.lv = 30
            const owned = new Set(s.player.heros_info.heros.map((h) => h.conf_id)),
                avatars = new Set([mainHeroConfigId(f.tables, 1), mainHeroConfigId(f.tables, 2)]),
                add = f.tables
                    .get('hero')
                    .filter((r) => r.isUsable === 1 && !owned.has(r.id) && !avatars.has(r.id))
                    .slice(0, 3)
            assert.equal(add.length, 3)
            grantRewards(
                f.tables,
                s,
                add.map((r) => ({ itemtype: 1, itemid: r.id, itemnum: 1 })),
            )
            grantRewards(f.tables, s, [{ itemtype: 9, itemid: 10037, itemnum: 3 }])
        })
        const heroes = permanentHeroFavorRecords(f.tables, state())
                .map((r) => r.actor)
                .slice(0, 4),
            souls = state()
                .player.soulessence_infos.soulessences.filter((s) => s.id === 10037)
                .slice(0, 3),
            manager = state().player.group_mgrs.find((m) => m.type === 1)
        assert.equal(heroes.length, 4)
        assert.equal(souls.length, 3)
        const [a, b, c, d] = heroes,
            form = (ids) =>
                call('QuickChangeGroupInfo', {
                    type: 1,
                    id: manager.cur_group,
                    infos: ids.map((hero_guid) => ({ hero_guid, pet_guid: '0' })),
                })
        form([a.guid, b.guid, d.guid])
        for (const [i, hero] of [a, b, c].entries())
            call('MoveSoulEssence', { hero_id: hero.guid, guid: souls[i].guid })
        assert.equal(raw(), 2, 'a third equipped bench hero cannot satisfy the active-party goal')
        assert.deepEqual(state().journey.targets[4050101], { value: 2, complete: false, claimed: false })
        const duplicate = structuredClone(state()),
            g = duplicate.player.group_mgrs.find((m) => m.type === 1).groups.find((g) => g.id === manager.cur_group)
        g.heros = [a, a, a].map((h) => ({ hero_id: h.guid, pet_id: '0' }))
        assert.equal(raw(duplicate), 1)
        const before = structuredClone(state()),
            beforeDisk = disk(),
            signature = journeyTeamSoulSignature(state()),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'SCProtoJourneySync') throw Error('team-soul-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => form([a.guid, b.guid, c.guid]), /team-soul-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), beforeDisk)
        const result = form([a.guid, b.guid, c.guid]),
            sync = result.find((p) => p.id === 11880),
            ack = f.protocol.byName.get('CSProtoQuickChangeGroupInfo').id
        assert(sync)
        assert.equal(raw(), 3)
        assert.equal(decode(sync).journey_target.find((r) => r.target_id === 4050101).target_reward_status, 1)
        assert(result.indexOf(sync) < result.findIndex((p) => p.id === ack))
        assert.notEqual(
            journeyTeamSoulSignature(state()),
            signature,
            'hero changes are visible even when every pet slot remains empty',
        )
        const effective = structuredClone(state())
        effective.abyssRun = { map_id: effective.world.map_id }
        effective.player.group_mgrs = effective.player.group_mgrs.filter((m) => m.type !== 7)
        effective.player.group_mgrs.push({
            type: 7,
            cur_group: 1,
            groups: [{ id: 1, heros: [{ hero_id: a.guid, pet_id: '0' }] }],
        })
        assert.equal(raw(effective), 1, 'effective solo mode formation replaces the normal party scope')
        const receipt = structuredClone(state().journey.targets[4050101])
        call('MoveSoulEssence', { hero_id: a.guid, guid: 0 })
        assert.equal(raw(), 2)
        assert.deepEqual(state().journey.targets[4050101], receipt)
        assert.deepEqual(JSON.parse(disk().state).journey.targets[4050101], receipt)
        peer = {}
        call('EnterGame', { open_id: f.name })
        assert.equal(raw(), 2)
        assert.deepEqual(state().journey.targets[4050101], receipt)
    } finally {
        f.store.close()
    }
})
