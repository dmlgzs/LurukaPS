import test from 'node:test'
import assert from 'node:assert/strict'
import { ornamentFixture } from './helpers/ornament-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { createCustomOrnaments } from '../src/ornaments.js'
import { ornamentStarPlan } from '../src/ornament-star.js'
import { ornamentProgressValue } from '../src/ornament-progress.js'
import { grantRewards } from '../src/rewards.js'
import { journeyModel } from '../src/journey.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'

test('current6034 advances star inventory and a real five-part worn set without confusing level, quality or rarity', () => {
    const f = ornamentFixture('ornament-star-progress-current'),
        { tables } = f,
        raw = (p, s = f.state()) => ornamentProgressValue(tables, s, p),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        const jm = journeyModel(tables),
            am = achievementCatalogue(tables)
        assert(
            [4050412, 4050413, 4050414, 4050415, 4050416, 4050417, 4050418].every(
                (id) => jm.byTarget.get(id).supported,
            ),
        )
        assert.equal(am.rules.get(4010021).supported, true)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            s.player.basic_info.lv = 30
            s.ornaments = []
            const custom = tables.get('accessory_customed').find((r) => {
                const config = tables.find('accessory', r.accessoryId)
                return config?.rarity === 4 && config.type === 1 && !r.grade
            })
            assert(custom)
            createCustomOrnaments(tables, s, custom.id, 6, () => 0)
        })
        const target = f.state().ornaments[0].guid,
            hero = f.state().player.group_mgrs.find((m) => m.type === 1).groups[0].control,
            item = () => f.state().ornaments.find((r) => r.guid === target)
        assert.equal(item().grade, 0)
        assert.equal(tables.find('accessory', item().id).type, 1)
        // Deliver unlocks for the qualified save before exercising the star
        // operation. Otherwise its first request also opens the journey tab.
        f.call('SetLockOrnament', { guid: target, lock: false })
        const highQuality = structuredClone(f.state())
        highQuality.ornaments.find((r) => r.guid === target).quality = 5
        assert.equal(raw([15033, 0, 1, 1], highQuality), 0)
        const upgrade = () => {
            const row = tables.get('accessory_upgrade').find((r) => r.rarity === 4 && r.grade === item().grade + 1),
                donors = f
                    .state()
                    .ornaments.filter((r) => r.guid !== target && r.id === item().id && !r.grade)
                    .slice(0, row.count)
                    .map((r) => r.guid),
                request = { target_guid: target, material_guids: donors },
                plan = ornamentStarPlan(tables, f.state(), request)
            f.store.transact(f.session.id, 0, (s) => grantRewards(tables, s, plan.costs))
            return request
        }
        const first = upgrade(),
            before = structuredClone(f.state()),
            beforeDisk = disk(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'SCProtoJourneySync') throw Error('ornament-star-progress-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => f.call('OrnamentGradeUp', first), /ornament-star-progress-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), beforeDisk)
        const one = f.call('OrnamentGradeUp', first),
            sync = one.find((p) => p.id === 11880)
        assert.equal(item().grade, 1)
        assert.equal(decode(sync).journey_target.find((r) => r.target_id === 4050412).target_reward_status, 1)
        assert(
            one.indexOf(sync) < one.findIndex((p) => p.id === 6034),
            JSON.stringify(one.map((p) => ({ id: p.id, name: f.protocol.byId.get(p.id)?.name }))),
        )
        f.call('OrnamentGradeUp', upgrade())
        assert.equal(item().grade, 2)
        assert.equal(f.state().journey.targets[4050413].complete, true)
        const others = []
        f.store.transact(f.session.id, 0, (s) => {
            // Four trusted three-star pieces isolate the final-slot upgrade;
            // this is not replay of twelve additional material/cost chains.
            for (let slot = 2; slot <= 5; slot++) {
                const custom = tables.get('accessory_customed').find((r) => {
                    const c = tables.find('accessory', r.accessoryId)
                    return c?.rarity === 4 && c.type === slot && !r.grade
                })
                assert(custom)
                const [piece] = createCustomOrnaments(tables, s, custom.id, 1, () => 0)
                piece.grade = 3
                others.push(piece.guid)
            }
        })
        for (const ornament_guid of [target, ...others]) f.call('MoveOrnament', { hero_id: hero, ornament_guid })
        assert.equal(raw([16018, 5, 3, 1]), 0)
        assert.equal(raw([15033, 0, 3, 3]), 4)
        const highLevel = structuredClone(f.state())
        highLevel.ornaments.find((r) => r.guid === target).lv = 6
        assert.equal(raw([16018, 5, 3, 1], highLevel), 0, 'strengthening level cannot supply the missing star')
        const three = f.call('OrnamentGradeUp', upgrade())
        assert.equal(item().grade, 3)
        assert.equal(raw([16018, 5, 3, 1]), 1)
        assert.equal(raw([15033, 0, 3, 3]), 5)
        assert.equal(f.state().journey.targets[4050414].complete, true)
        assert.equal(f.state().journey.targets[4050415].complete, true)
        assert.equal(f.state().journey.targets[4050416].complete, true)
        assert.equal(
            decode(three.find((p) => p.id === 11880)).journey_target.find((r) => r.target_id === 4050416)
                .target_reward_status,
            1,
        )
        const broken = structuredClone(f.state())
        broken.ornaments.find((r) => r.guid === others[0]).wear_hero = '0'
        assert.equal(raw([16018, 5, 3, 1], broken), 0)
        const trial = structuredClone(f.state())
        trial.ornaments.find((r) => r.guid === others[0]).trial = true
        assert.equal(raw([16018, 5, 3, 1], trial), 0)
        const invalid = structuredClone(f.state())
        invalid.ornaments.find((r) => r.guid === target).grade = 999
        assert.equal(raw([15033, 0, 3, 1], invalid), 4)
        assert.equal(raw([16018, 5, 3, 1], invalid), 0)
        const six = structuredClone(f.state())
        six.ornaments.find((r) => r.guid === target).grade = 6
        const gold = achievementSnapshot(tables, six, 1800000000).achievements.find((r) => r.id === 4010021)
        assert.deepEqual(gold.count, [1])
        assert(BigInt(gold.finish_time) > 0n)
        const receipt = structuredClone(f.state().journey.targets[4050416])
        f.call('RemoveOrnament', { hero_id: hero, type: 1 })
        assert.equal(raw([16018, 5, 3, 1]), 0)
        assert.deepEqual(f.state().journey.targets[4050416], receipt)
        assert.deepEqual(JSON.parse(disk().state).journey.targets[4050416], receipt)
        f.reload()
        assert.deepEqual(f.state().journey.targets[4050416], receipt)
        assert.equal(f.state().ornaments.find((r) => r.guid === target).grade, 3)
    } finally {
        f.store.close()
    }
})
