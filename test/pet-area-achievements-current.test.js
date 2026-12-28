import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { completeExplorationMissions } from '../src/exploration-progress.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { achievementCatalogue, observeAchievements } from '../src/achievements.js'
import { ErrorCode } from '../src/error-codes.js'

test('approved area pet mastery uses all completed current pet missions, including special goals and a final real GM acquisition', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-area-achievements-')),
        file = path.join(directory, 'private.sqlite'),
        name = 'pet-area-achievements-current'
    let f = petModelFixture(name, file)
    const state = () => f.state(),
        entry = (id) => state().achievements.entries[id],
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        const goals = f.tables.get('achievement').filter((r) => r.finishCondition.startsWith('16014#')),
            missions = f.tables
                .get('explore')
                .filter((r) => [5, 9].includes(r.exploreType) && r.condition.startsWith('12040|')),
            bindings = goals.map((goal) => {
                const [kind, area, map] = goal.finishCondition.split('#').map(Number)
                return {
                    goal,
                    area,
                    map,
                    missions: missions.filter((m) => m.regionid === map && (!area || m.areaid === area)),
                }
            }),
            selected = bindings.find(
                (b) =>
                    b.area &&
                    b.missions.some((m) => m.exploreType === 9) &&
                    b.missions.some(
                        (m) => m.exploreType === 5 && petModelEligibility(f.tables, Number(m.kibo)).eligible,
                    ),
            ),
            last = selected.missions.find(
                (m) => m.exploreType === 5 && petModelEligibility(f.tables, Number(m.kibo)).eligible,
            ),
            wholeMap = bindings.find((b) => b.map === selected.map && !b.area)
        assert.equal(goals.length, 11)
        assert(wholeMap)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            // Trusted already-completed area history, not a replay of every
            // species acquisition. The final goal still has no owned source.
            completeExplorationMissions(
                f.tables,
                s,
                1799999900,
                selected.missions.filter((m) => m.id !== last.id).map((m) => ({ id: m.id, num: 1 })),
            )
        })
        assert.throws(() => f.call('AchievementReward', { u32: selected.goal.id }), {
            code: ErrorCode.AchievementIsRunning,
        })
        assert(goals.every((g) => achievementCatalogue(f.tables).rules.get(g.id).supported))
        const before = state(),
            saved = disk(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(9900).rsp && value.achievements?.some((r) => r.id === selected.goal.id))
                throw new Error('area mastery sync codec failure')
            return encode.call(this, type, value)
        }
        const grant = () => f.call('GMCommand', modelCommand('give', [5, Number(last.kibo), 1]))
        assert.throws(grant, /area mastery sync codec failure/)
        f.protocol.encode = encode
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const packets = grant(),
            exploration = packets.findIndex(
                (p) => p.id === 9125 && decode(p).mission_info?.some((r) => r.exploration_id === last.id && r.complete),
            ),
            achievement = packets.findIndex(
                (p) => p.id === 9900 && decode(p).achievements.some((r) => r.id === selected.goal.id),
            ),
            ack = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoGMCommand').id)
        assert(exploration >= 0 && achievement > exploration && ack > achievement)
        assert.equal(entry(selected.goal.id).value, 1)
        assert(entry(selected.goal.id).finishTime > 0)
        assert(!entry(wholeMap.goal.id)?.finishTime)
        const withoutSpecial = structuredClone(state()),
            special = selected.missions.find((m) => m.exploreType === 9)
        withoutSpecial.exploration.mission_info = withoutSpecial.exploration.mission_info.filter(
            (r) => r.exploration_id !== special.id,
        )
        delete withoutSpecial.achievements.entries[selected.goal.id]
        observeAchievements(f.tables, withoutSpecial, 1800000000, new Set([selected.goal.id]))
        assert(
            !withoutSpecial.achievements.entries[selected.goal.id]?.finishTime,
            'special pet goal cannot be trimmed from the area',
        )
        const released = structuredClone(state())
        released.pets = []
        delete released.achievements.entries[selected.goal.id]
        observeAchievements(f.tables, released, 1800000000, new Set([selected.goal.id]))
        assert(
            released.achievements.entries[selected.goal.id].finishTime > 0,
            'completed exploration remains proof without current inventory',
        )
        f.call('AchievementReward', { u32: selected.goal.id })
        assert(entry(selected.goal.id).claimed)
        const terminal = structuredClone(entry(selected.goal.id))
        f.call('AchievementReward', { u32: selected.goal.id })
        assert.deepEqual(entry(selected.goal.id), terminal)
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(entry(selected.goal.id), terminal)
    } finally {
        f.store.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
