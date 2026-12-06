import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'

test('Pengpeng counts correlated fourth-stage hits rather than starts or damage amounts, and commits milestones atomically', () => {
    const f = petModelFixture('pengpeng-hit-current'),
        state = () => f.state(),
        total = () => state().pengpengHitProgress?.total ?? '0',
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030060,
        targetCount = f.tables.find('achievement', goal).param,
        target = ((3n << 56n) | 200585n).toString()
    let ms = 1800000000000,
        sequence = 0
    f.game.clock = () => Math.floor(ms / 1000)
    f.game.arenaClockMs = () => ms
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [101007, 107002] })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 101007),
                other = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: hero.guid, pet_id: '0' },
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = hero.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 101007),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            xyz = f.tables
                .find('worldmap_100', 200585)
                .position.split('|')
                .map((n) => Math.round(Number(n) * 100))
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero.guid, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [target] })
        const frame = ({
                actor = hero,
                skill = 10100704,
                config = 101007017,
                timed = true,
                element = true,
                hp = 0,
                index = true,
            } = {}) => {
                const uid = String(200000 + ++sequence),
                    rows = [],
                    request = {
                        base_time: String(++ms),
                        uint64_dic: [actor.guid, target, uid, String(config), String(skill)],
                        battle_info: rows,
                    }
                if (element)
                    rows.push({
                        element_info: {
                            op: 1,
                            tar_id: '2',
                            uniqueId: '3',
                            buff: {
                                cfg_id: 4,
                                attacker_id: '1',
                                executor_id: '2',
                                creator_id: '1',
                                source_id: '1',
                                from_type: 1,
                                from_params: skill,
                                begin_time: '0',
                            },
                            ...(timed ? { verify_info: { source_type: 1, op_time: '0' } } : {}),
                        },
                    })
                rows.push({
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        skill_id: 5,
                        element_uniqueId: '3',
                        hp_change: hp,
                        dmg_inc_id: index ? sequence : 0,
                    },
                })
                return request
            },
            hit = (r) => f.call('BattleInfoReduce', r)
        f.call('SkillStart', { unit_id: hero.guid, skill: { skill_id: 10100704, index: 1 }, op_time: String(ms) })
        assert.equal(total(), '0', 'a cast without a target hit is not progress')
        hit(frame({ element: false }))
        hit(frame({ timed: false }))
        hit(frame({ index: false }))
        hit(frame({ actor: other }))
        hit(frame({ skill: 10100701, config: 101007088 }))
        hit(frame({ config: 101007088 }))
        hit(frame({ skill: 10100710, config: 101007098 }))
        assert.equal(total(), '0', 'no guessed actor, timing, source or first-stage/heavy replacement')
        const first = frame(),
            sqlBefore = disk()
        hit(first)
        assert.equal(total(), '1', 'a correlated hit may deal zero HP damage')
        assert.deepEqual(disk(), sqlBefore, 'normal combat remains deferred')
        const receipt = structuredClone(state().pengpengHitProgress)
        hit(first)
        assert.deepEqual(state().pengpengHitProgress, receipt, 'native damage retry must not count again')
        const amountHit = frame({ config: 101007116, hp: -7 })
        hit(amountHit)
        assert.equal(total(), '2', 'damage amount7 is still one hit')
        const batch = frame(),
            beforeBatchRevision = state().pengpengHitProgress.revision
        batch.battle_info.push({ hurt_info: { ...batch.battle_info.at(-1).hurt_info, dmg_inc_id: ++sequence } })
        hit(batch)
        assert.equal(total(), '4', 'two accepted native hits in one report count twice')
        assert.equal(state().pengpengHitProgress.revision, beforeBatchRevision + 1, 'one aggregate update per report')
        const original = structuredClone(activeFormationManager(state()))
        f.store.transact(f.session.id, 0, (s) => {
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = other.guid
        })
        hit(frame({ config: 101007152 }))
        assert.equal(total(), '4', 'an off-formation permanent hero does not participate')
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(activeFormationManager(s), original)
            s.pengpengHitProgress = { ...s.pengpengHitProgress, total: String(targetCount - 1) }
        })
        const final = frame({ config: 101007185 }),
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === targetCount)) {
                intercepted = true
                throw Error('pengpeng-hit-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => hit(final), /pengpeng-hit-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const frames = hit(final)
        assert.equal(total(), String(targetCount))
        assert.equal(state().pengpengHitProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).pengpengHitProgress.total, String(targetCount))
        assert(
            frames.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((r) => r.id === goal),
            ),
        )
        hit(final)
        assert.equal(total(), String(targetCount))
        hit(frame({ config: 101007204 }))
        assert.equal(total(), String(targetCount + 1))
        assert.equal(state().pengpengHitProgress.noticeRevision, 1)
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(total(), String(targetCount + 1))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
