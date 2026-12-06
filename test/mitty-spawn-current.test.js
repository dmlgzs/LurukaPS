import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'

test('Mitty counts native arrow-child thunderball births with default source0 and persists one atomic milestone', () => {
    const f = petModelFixture('mitty-spawn-current'),
        state = () => f.state(),
        count = () => state().mittySpawnProgress?.counts[16062] ?? '0',
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030061,
        target = f.tables.find('achievement', goal).param
    let ms = 1800000000000,
        index = 0,
        entity = 100
    f.game.clock = () => Math.floor(ms / 1000)
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [108003, 107002] })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 108003),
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
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 108003),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            native = () => String((BigInt(f.session.id) << 32n) | BigInt(++index)),
            guid = () => String((16n << 56n) | (BigInt(++entity) << 32n) | BigInt(f.session.id)),
            create = (items, owner = hero) =>
                f.call('CreateBullet', { unit_id: owner.guid, op_time: String(ms + 50), bullet_info: items }),
            arrow = ({ config = 10800317, skill = 10800342, behavior = -1223147896, owner = hero } = {}) => {
                const root = {
                    battle_index: native(),
                    op_time: String(++ms),
                    source_type: 0,
                    source_id: '0',
                    related_index: '0',
                }
                f.call('SkillStart', {
                    unit_id: owner.guid,
                    skill: { skill_id: skill, index: 0 },
                    op_time: root.op_time,
                    verify_info: root,
                })
                return {
                    bullet_id: guid(),
                    config_id: config,
                    skill_id: skill,
                    creator_id: owner.guid,
                    verify_info: {
                        battle_index: native(),
                        op_time: String(++ms),
                        source_type: 1,
                        source_id: String(behavior),
                        related_index: root.battle_index,
                    },
                }
            },
            ball = (parent, config = 10800306) => ({
                bullet_id: guid(),
                config_id: config,
                skill_id: parent.skill_id,
                creator_id: parent.bullet_id,
                verify_info: {
                    battle_index: native(),
                    op_time: String(++ms),
                    source_type: 0,
                    source_id: '0',
                    related_index: parent.verify_info.battle_index,
                },
            })
        const parent = arrow()
        create([parent])
        assert.equal(count(), '0', 'a launch is not the child ball')
        const wrongType = ball(parent)
        wrongType.verify_info.source_type = 3
        create([wrongType])
        const missing = ball(parent)
        missing.creator_id = guid()
        create([missing])
        const wrongRelated = ball(parent)
        wrongRelated.verify_info.related_index = parent.verify_info.related_index
        create([wrongRelated])
        const foreign = ball(parent)
        foreign.verify_info.battle_index = String((BigInt(f.session.id + 1) << 32n) | 1n)
        create([foreign])
        assert.equal(count(), '0', 'enum guessing, absent parents, wrong relations and foreign indexes do not count')
        const first = ball(parent),
            sqlBefore = disk()
        create([first])
        assert.equal(count(), '1', 'actual charged-ball creation counts before any hit or discharge')
        assert.deepEqual(disk(), sqlBefore, 'ordinary birth progress remains deferred')
        const once = structuredClone(state().mittySpawnProgress)
        create([first])
        assert.deepEqual(state().mittySpawnProgress, once)
        f.store.transact(f.session.id, 0, (s) => {
            delete s.combat.bullets[first.bullet_id]
        })
        create([first])
        assert.equal(count(), '1', 'native origin receipt survives loss of the bounded child journal')
        const weak = arrow({ config: 10800314, skill: 10800341, behavior: 303471602 })
        create([weak, ball(weak, 10800313)])
        assert.equal(count(), '2', 'the current weak-ball graph is distinct from the launched weak arrow')
        const counter = arrow({ config: 10800309, skill: 10800349, behavior: 321679644 })
        create([counter, ball(counter, 10800307)])
        assert.equal(count(), '3', 'counter-ball prefab is a real third current variant')
        const otherParent = arrow({ owner: other })
        create([otherParent, ball(otherParent)], other)
        assert.equal(count(), '3', 'another actor cannot use the matching asset IDs as Mitty')
        f.store.transact(f.session.id, 0, (s) => {
            s.mittySpawnProgress = {
                ...s.mittySpawnProgress,
                counts: { ...s.mittySpawnProgress.counts, 16062: String(target - 1) },
            }
        })
        const pendingBirth = ball(parent),
            invalidTail = { bullet_id: guid(), config_id: 0 },
            preInvalid = structuredClone(state())
        assert.throws(() => create([pendingBirth, invalidTail]), /Invalid bullet/)
        assert.deepEqual(state(), preInvalid, 'a later bad item rolls back both the birth and journal')
        const final = [pendingBirth, ball(parent)],
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === target)) {
                intercepted = true
                throw Error('mitty-birth-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => create(final), /mitty-birth-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = create(final)
        assert.equal(count(), String(target + 1))
        assert.equal(state().mittySpawnProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).mittySpawnProgress.counts[16062], String(target + 1))
        assert(
            packets.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((r) => r.id === goal),
            ),
        )
        create(final)
        assert.equal(count(), String(target + 1))
        create([ball(parent)])
        assert.equal(count(), String(target + 2))
        assert.equal(state().mittySpawnProgress.noticeRevision, 1)
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(count(), String(target + 2))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
