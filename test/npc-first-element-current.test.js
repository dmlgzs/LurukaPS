import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'
import * as numerical from '../src/npc-kibo-damage-amounts.js'

test('actual first deployments seal native positive restraint directions once before combat with atomic durable achievements', async () => {
    const f = petModelFixture('npc-first-element-current'),
        state = () => f.state(),
        arena = () => state().combat.npcDuel,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    let now = 1800000000,
        ids
    f.game.clock = () => now
    try {
        assert([5020006, 5020007].every((id) => achievementCatalogue(f.tables).rules.get(id).supported))
        const { npcFirstElementDirections } = await import('../src/npc-first-element-progress.js')
        // Independent current native priority: a positive and negative pair
        // is partial restraint, although the numerical coefficients sum to0.
        assert.equal(numerical.arenaElementRestraint(f.tables, 1, [6, 4], true), 0)
        assert.equal(numerical.arenaElementRestraintType(f.tables, 1, [6, 4]), 2)
        assert.equal(numerical.arenaElementRestraintType(f.tables, 1, [6, 1]), 3)
        assert.deepEqual(npcFirstElementDirections(f.tables, [1, 6], [4, 3]), [1, 2])
        const list = (text) => String(text).split('|').map(Number),
            positive = (a, b) =>
                a.some((element) =>
                    f.tables
                        .find('element_type', element)
                        .kiboRestraint.split('|')
                        .some((part) => {
                            const [target, value] = part.split('#').map(Number)
                            return b.includes(target) && value > 0
                        }),
                ),
            ownElements = list(f.tables.find('pet', 500001).element),
            candidates = f.tables
                .get('kibo_duel')
                .filter(
                    (row) =>
                        row.type === 1 &&
                        row.duelMode === 1 &&
                        row.levelType === 0 &&
                        row.areaType === 1 &&
                        row.areaLevel <= 8,
                ),
            other = (row) => list(f.tables.find('pet', Number(row.enemy.split('|')[0])).element),
            ahead = candidates.find((row) => positive(ownElements, other(row)) && !positive(other(row), ownElements)),
            behind = candidates.find((row) => positive(other(row), ownElements) && !positive(ownElements, other(row)))
        assert(ahead && behind)
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const old = new Set(s.pets.map((p) => p.guid))
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 8 }])
            ids = s.pets.filter((p) => !old.has(p.guid)).map((p) => p.guid)
        })
        const enter = (duel) => {
            f.call('KiboDuelGetGroup', { u32: duel.id })
            const group = {
                ...structuredClone(state().kiboDuelGroups[0]),
                slot: 1,
                duel_id: duel.id,
                pet_guids: ids.map((id) => ({ id, is_trial: false })),
            }
            f.call('KiboDuelGroupChange', { type: 6, group })
            f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 1 })
            f.call('MultiCampaignCreate', { dungeon_id: duel.dungeonId })
            f.call('MultiCampaignPlayerLoaded')
            f.call('MultiCampaignPlayerLoadFinish')
            const previous = structuredClone(state().npcFirstElementProgress)
            f.call('KiboDuelArenaSetFirstReq', { pet_guid: ids[6] })
            assert.deepEqual(state().npcFirstElementProgress, previous, 'preview is not first deployment')
            f.call('KiboDuelArenaFirstConfirmReq')
            assert.equal(state().multiCampaign.arena_status, 6)
            assert.deepEqual(
                state().npcFirstElementProgress,
                previous,
                'confirmation and movie alone do not grant credit',
            )
            now = Math.ceil(arena().intro_until)
        }
        enter(ahead)
        const before = structuredClone(state()),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...rest) {
            if (type === notice && value.achievements.some((a) => a.id === 5020006 && a.count[0] === 1)) {
                intercepted = true
                throw Error('npc-first-element-codec')
            }
            return encode.call(this, type, value, ...rest)
        }
        assert.throws(() => f.game.tickArena(f.session.id, f.session), /npc-first-element-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        assert(f.game.tickArena(f.session.id, f.session).some((p) => p.id === 9900))
        assert.equal(state().multiCampaign.arena_status, 4)
        assert.equal(state().npcFirstElementProgress.flags[1], true)
        assert.equal(state().npcFirstElementProgress.flags[2], false)
        assert.equal(arena().firstElementReceipt.self.sourceGuid, ids[6])
        assert.equal(
            JSON.parse(sql().state).npcFirstElementProgress.flags[1],
            true,
            'the first-time notice must already be durable',
        )
        const first = structuredClone(state().npcFirstElementProgress)
        f.game.tickArena(f.session.id, f.session)
        assert.deepEqual(state().npcFirstElementProgress, first)
        f.call('MultiCampaignQuit')
        assert.deepEqual(
            state().npcFirstElementProgress,
            first,
            'a later surrender does not undo an accepted first deployment',
        )
        enter(behind)
        f.game.tick(f.session.id, f.session)
        assert.equal(state().multiCampaign.arena_status, 4)
        assert.equal(state().npcFirstElementProgress.flags[2], true)
        assert.equal(
            JSON.parse(sql().state).npcFirstElementProgress.flags[2],
            true,
            'the general tick path also persists a newly sealed direction',
        )
        const both = structuredClone(state().npcFirstElementProgress)
        f.call('MultiCampaignQuit')
        for (const id of [5020006, 5020007]) {
            f.call('AchievementReward', { u32: id })
            assert(state().achievements.entries[id].claimed)
        }
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(state().npcFirstElementProgress, both)
        assert([5020006, 5020007].every((id) => state().achievements.entries[id].claimed))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
