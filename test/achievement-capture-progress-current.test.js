import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'
import { restoreCapturedProgress } from '../src/achievement-capture-progress.js'
import { committedPlayer } from './helpers/committed-player.js'
import { recordLoginDay } from '../src/login-day-progress.js'

const report = (id, ...count) => ({ id, achievement_id: id, count, finish_time: '0', is_reward: false })
const now = 1800000000

test('imported login totals and streaks carry across transfer once, without inventing missing days or species', () => {
    const f = petModelFixture('capture-achievements-login')
    try {
        const state = structuredClone(f.state())
        delete state.loginDayProgress
        const model = achievementCatalogue(f.tables)
        const ids = [4030002, 4030005, 4020043, 4020029]
        const input = [report(ids[0], 20), report(ids[1], 20), report(ids[2], 4), report(ids[3], 4)]
        restoreCapturedProgress(f.tables, state, now, model, input)
        const read = (s, days) => {
            const when = now + days * 86400
            recordLoginDay(f.tables, s, when)
            return achievementSnapshot(f.tables, s, when, ids).achievements.map((r) => r.count[0])
        }
        const sameDay = structuredClone(state)
        assert.deepEqual(read(sameDay, 0), [20, 20, 4, 4])
        assert.deepEqual(read(sameDay, 1), [21, 21, 4, 4])
        assert.equal(state.petCombatSpeciesProgress, undefined)
        assert.deepEqual(read(state, 10), [21, 21, 4, 4])
        assert.deepEqual(read(state, 10), [21, 21, 4, 4])
        assert.deepEqual(read(state, 11), [22, 22, 4, 4])
        state.petCombatSpeciesProgress = { version: 1, revision: 1, species: [500024, 500001] }
        assert.deepEqual(read(state, 13), [22, 23, 4, 4])
        assert.equal(state.loginDayProgress.totalDays, 3)
        assert.equal(state.loginDayProgress.streakDays, 1)
        state.petCombatSpeciesProgress.species.push(500035, 500072, 500156)
        assert.deepEqual(read(state, 14), [22, 24, 5, 4])
    } finally {
        f.store.close()
    }
})

test('imported 9900 counters retain each branch and subtract overlap without creating local events', () => {
    const f = petModelFixture('captured-achievement-branches')
    try {
        const model = achievementCatalogue(f.tables),
            state = structuredClone(f.state())
        state.petSignatureUseProgress = { version: 1, counts: { 206: '126' } }
        const records = [
            report(5030019, 228, 365),
            report(5030022, 338),
            report(3020038, 0, 0, 0, 1, 1, 0, 0, 1, 0),
            report(5030020, 999),
            report(5030016, 1000),
            report(5030017, -1),
        ]
        const ids = records.map((r) => r.id)
        restoreCapturedProgress(f.tables, state, now, model, records)
        const read = () => achievementSnapshot(f.tables, state, now, ids).achievements.map((a) => a.count)
        assert.deepEqual(read(), [[228, 365], [338], records[2].count, [0, 0], [0], [0]])
        assert.equal(state.heroSkillUseProgress, undefined)
        assert.equal(state.petSignatureUseProgress.counts[206], '126')
        assert.equal(state.petPuzzleProgress, undefined)
        state.heroSkillUseProgress = { version: 1, counts: { 22: '1', 8: '3' } }
        state.petSignatureUseProgress.counts[206] = '127'
        assert.deepEqual(read().slice(0, 2), [[229, 368], [339]])
        assert.deepEqual(read().slice(0, 2), [[229, 368], [339]])
        assert.equal(state.achievements.entries[5030019].value, 368)
        assert.equal(state.achievements.entries[3020038].value, 3)
    } finally {
        f.store.close()
    }
})

test('a real SkillStart finishes only the imported tier at its boundary, with rollback and replay protection', () => {
    const f = petModelFixture('captured-achievement-boundary')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            const draft = structuredClone(s)
            restoreCapturedProgress(f.tables, draft, now, achievementCatalogue(f.tables), [
                report(5030013, 999),
                report(5030014, 999),
            ])
            s.achievements = draft.achievements
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const state = f.state(),
            manager = activeFormationManager(state),
            group = manager.groups.find((g) => g.id === manager.cur_group),
            hero = state.player.heros_info.heros.find((h) => h.guid === group.control),
            config = heroBattleConfig(f.tables, hero) || f.tables.find('hero', hero.conf_id),
            op_time = String(now * 1000)
        const request = {
            unit_id: hero.guid,
            skill: { skill_id: pairs(config.skillList).get(3) },
            op_time,
            verify_info: {
                battle_index: String((BigInt(f.session.id) << 32n) | 1n),
                related_index: '0',
                op_time,
                source_type: 0,
                source_id: '0',
            },
        }
        const hit = () => f.call('SkillStart', request)
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, value, ...rest) {
                if (type === f.protocol.byId.get(9901).rsp && value.id === 5030013) throw Error('captured-9901')
                return encode.call(this, type, value, ...rest)
            }
            assert.throws(hit, /captured-9901/)
            assert.equal(f.state().achievements.entries[5030013].value, 999)
        } finally {
            f.protocol.encode = encode
        }
        const packets = hit()
        const notices = (packets) =>
            packets.filter(
                (p) => p.id === 9901 && f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).id === 5030013,
            )
        assert.equal(notices(packets).length, 1)
        assert.equal(notices(hit()).length, 0)
        f.store.flushPending()
        const disk = committedPlayer(f.store, f.session.id).persisted
        assert.equal(disk.heroSkillUseProgress.counts[3], '1')
        assert.equal(disk.achievements.entries[5030013].finishTime, now)
        assert.equal(disk.achievements.entries[5030013].capture, undefined)
        assert.equal(disk.achievements.entries[5030014].value, 1000)
        assert.equal(disk.achievements.entries[5030014].finishTime, 0)
        assert.deepEqual(disk.achievements.entries[5030014].capture.offsets, [999])
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(f.state().achievements.entries[5030014].value, 1000)
    } finally {
        f.store.close()
    }
})
