import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
function fixture() {
    const previous = process.env.LURUKAPS_TEST_LAYOUT
    process.env.LURUKAPS_TEST_LAYOUT = '5'
    try {
        return petModelFixture('abby-break-current')
    } finally {
        if (previous === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = previous
    }
}
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { combatEnemyRoot } from '../src/combat-enemy-lifecycle.js'
import { enemyBreakProperties } from '../src/combat-break.js'
import { achievementCatalogue } from '../src/achievements.js'

test('Abby dragon-breath full Break follows the accepted timed damage edge, not casts or client flags, and rolls back the milestone', () => {
    const f = fixture(),
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030062,
        targetCount = f.tables.find('achievement', goal).param,
        target = ((3n << 56n) | 200585n).toString()
    let ms = 1800000000000,
        sequence = 0
    f.game.clock = () => Math.floor(ms / 1000)
    f.game.arenaClockMs = () => ms
    try {
        assert.equal(f.store.layoutVersion, 5)
        assert(achievementCatalogue(f.tables).rules.get(goal).supported, '16063 must use the shared finish engine')
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [107003, 107002] })
            const abby = s.player.heros_info.heros.find((h) => h.conf_id === 107003),
                other = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: abby.guid, pet_id: '0' },
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = abby.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const abby = state().player.heros_info.heros.find((h) => h.conf_id === 107003),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            row = f.tables.find('worldmap_100', 200585),
            xyz = row.position.split('|').map((n) => Math.round(Number(n) * 100))
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: abby.guid, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [target] })
        const definition = enemyDefinition(f.tables, state(), target),
            properties = enemyBreakProperties(f.tables, definition),
            ready = () => {
                ms += properties.breakMs + properties.endMs + 100
                f.store.transact(f.session.id, ms / 1000, (s) => {
                    s.combat.serverBreaks = {
                        ...s.combat.serverBreaks,
                        [target]: {
                            ...properties,
                            generation: s.combat.enemyActivations[combatEnemyRoot(target)].generation,
                            pack_id: definition.pack_id,
                            count: 0,
                            value: 1,
                            weak_state: 0,
                            attacker: '0',
                            last_damage_ms: ms,
                            last_tick_ms: ms,
                            next_ms: ms + 1000,
                        },
                    }
                })
            },
            frame = (
                actor,
                skill,
                { timed = true, flag = false, element = true, config = 107003084, sourceSkill = skill } = {},
            ) => {
                const uid = String(100000 + ++sequence),
                    dictionary = [actor, target, uid, String(config), String(skill)],
                    hurt = {
                        from_id: '1',
                        tar_id: '2',
                        element_uniqueId: '3',
                        skill_id: 5,
                        hp_change: 0,
                        dmg_inc_id: sequence,
                        is_break: flag,
                    },
                    rows = []
                if (element)
                    rows.push({
                        element_info: {
                            tar_id: '2',
                            uniqueId: '3',
                            op: 1,
                            buff: {
                                cfg_id: 4,
                                attacker_id: '1',
                                executor_id: '2',
                                source_id: '1',
                                creator_id: '1',
                                from_type: 1,
                                from_params: sourceSkill,
                                begin_time: '0',
                            },
                            ...(timed ? { verify_info: { source_type: 1, op_time: '0' } } : {}),
                        },
                    })
                rows.push({ hurt_info: hurt })
                return { base_time: String(ms), uint64_dic: dictionary, battle_info: rows }
            },
            call = (request) => f.call('BattleInfoReduce', request)
        ready()
        call(frame(abby.guid, 10700313, { element: false, flag: true }))
        assert.equal(state().abbyBreakProgress, undefined, 'a client flag without a damage element is not a Break')
        call(frame(abby.guid, 10700313, { timed: false, flag: true }))
        assert.equal(state().abbyBreakProgress, undefined, 'untimed damage provenance does not manufacture an edge')
        const hp = state().combat.entities[target].hp
        call(frame(other.guid, 10700210))
        assert.equal(state().combat.serverBreaks[target].weak_state, 1, 'the ordinary server Break must actually occur')
        assert.equal(state().abbyBreakProgress, undefined, 'another hero cannot count as Abby')
        ready()
        call(frame(abby.guid, 10700310))
        assert.equal(state().combat.serverBreaks[target].weak_state, 1)
        assert.equal(state().abbyBreakProgress, undefined, 'the heavy attack is not dragon breath')
        ready()
        call(frame(abby.guid, 10700313, { config: 107003003 }))
        assert.equal(state().abbyBreakProgress, undefined, 'the dragon skill label cannot borrow normal-attack damage')
        ready()
        call(frame(abby.guid, 10700313, { sourceSkill: 10700310 }))
        assert.equal(
            state().abbyBreakProgress,
            undefined,
            'a hurt label cannot replace the actual element skill source',
        )
        ready()
        call(frame(abby.guid, 10700313))
        assert.equal(state().abbyBreakProgress.total, '1', 'the original dragon breath counts a real full edge')
        f.store.transact(f.session.id, ms / 1000, (s) => {
            s.player.heros_info.heros.find((h) => h.guid === abby.guid).hero_skin = 1070031
        })
        ready()
        call(frame(abby.guid, 1070030113, { config: 107003150 }))
        assert.equal(state().abbyBreakProgress.total, '2', 'current clothing control retains dragon-breath attribution')
        ready()
        f.store.transact(f.session.id, ms / 1000, (s) => {
            s.abbyBreakProgress = {
                version: 1,
                ownerId: f.session.id,
                condition: 16063,
                heroId: 107003,
                total: String(targetCount - 1),
                revision: 0,
                noticeRevision: 0,
            }
        })
        const request = frame(abby.guid, 10700313),
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === targetCount)) {
                intercepted = true
                throw Error('abby-break-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => call(request), /abby-break-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = call(request)
        assert.equal(state().abbyBreakProgress.total, String(targetCount))
        assert.equal(state().combat.entities[target].hp, hp, 'HP loss is not used as the Break amount')
        assert.equal(state().combat.serverBreaks[target].weak_state, 1)
        assert.equal(committedPlayer(f.store, f.session.id).persisted.abbyBreakProgress.total, String(targetCount))
        assert(
            packets.some(
                (p) =>
                    p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((row) => row.id === goal),
            ),
        )
        const counted = structuredClone(state().abbyBreakProgress)
        call(request)
        call(frame(abby.guid, 10700313, { flag: true }))
        assert.deepEqual(
            state().abbyBreakProgress,
            counted,
            'retry and hits during the same full Break do not recount it',
        )
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(state().abbyBreakProgress.total, String(targetCount))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
