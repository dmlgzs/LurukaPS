import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { combatEnemyRoot } from '../src/combat-enemy-lifecycle.js'
import { enemyBreakProperties } from '../src/combat-break.js'
import { achievementCatalogue } from '../src/achievements.js'
import { savedRow } from './helpers/committed-player.js'

test('Nono charged-heavy full Break follows the accepted timed damage edge, not casts or client flags, and rolls back the milestone', () => {
    const f = petModelFixture('nono-break-current'),
        state = () => f.state(),
        disk = () => savedRow(f.store, f.session.id),
        encode = f.protocol.encode,
        goal = 5030053,
        targetCount = f.tables.find('achievement', goal).param,
        target = ((3n << 56n) | 200585n).toString()
    let ms = 1800000000000,
        sequence = 0
    f.game.clock = () => Math.floor(ms / 1000)
    f.game.arenaClockMs = () => ms
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported, '16054 must use the shared finish engine')
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [199003, 107002] })
            const nono = s.player.heros_info.heros.find((h) => h.conf_id === 199003),
                other = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: nono.guid, pet_id: '0' },
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = nono.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const nono = state().player.heros_info.heros.find((h) => h.conf_id === 199003),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            row = f.tables.find('worldmap_100', 200585),
            xyz = row.position.split('|').map((n) => Math.round(Number(n) * 100))
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: nono.guid, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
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
            frame = (actor, skill, { timed = true, flag = false, element = true } = {}) => {
                const uid = String(100000 + ++sequence),
                    dictionary = [actor, target, uid, '199003037', String(skill)],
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
                                from_params: skill,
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
        call(frame(nono.guid, 19900310, { element: false, flag: true }))
        assert.equal(state().nonoBreakProgress, undefined, 'a client flag without a damage element is not a Break')
        call(frame(nono.guid, 19900310, { timed: false, flag: true }))
        assert.equal(state().nonoBreakProgress, undefined, 'untimed damage provenance does not manufacture an edge')
        const hp = state().combat.entities[target].hp
        call(frame(other.guid, 10700210))
        assert.equal(state().combat.serverBreaks[target].weak_state, 1, 'the ordinary server Break must actually occur')
        assert.equal(state().nonoBreakProgress, undefined, 'another hero cannot count as Nono')
        ready()
        call(frame(nono.guid, 19900313))
        assert.equal(state().combat.serverBreaks[target].weak_state, 1)
        assert.equal(state().nonoBreakProgress, undefined, 'the equipped ultimate is not the charged-heavy family')
        ready()
        f.store.transact(f.session.id, ms / 1000, (s) => {
            s.nonoBreakProgress = {
                version: 1,
                ownerId: f.session.id,
                condition: 16054,
                heroId: 199003,
                total: String(targetCount - 1),
                revision: 0,
                noticeRevision: 0,
            }
        })
        const request = frame(nono.guid, 19900310),
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === targetCount)) {
                intercepted = true
                throw Error('nono-break-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => call(request), /nono-break-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = call(request)
        const delta = (frames) => {
            const ack = frames.find((p) => p.id === 10706)
            assert(ack)
            return (
                f.protocol.decode(f.protocol.byId.get(10706).rsp, ack.payload).battle_info[0].hurt_info
                    .change_break_val ?? 0
            )
        }
        assert.equal(delta(packets), -1, 'only the last point remained on this bar')
        assert.equal(state().nonoBreakProgress.total, String(targetCount))
        assert.equal(state().combat.entities[target].hp, hp, 'HP loss is not used as the Break amount')
        assert.equal(state().combat.serverBreaks[target].weak_state, 1)
        assert.equal(JSON.parse(disk().state).nonoBreakProgress.total, String(targetCount))
        assert(
            packets.some(
                (p) =>
                    p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((row) => row.id === goal),
            ),
        )
        const counted = structuredClone(state().nonoBreakProgress)
        assert.equal(delta(call(request)), 0)
        assert.equal(delta(call(frame(nono.guid, 19900310, { flag: true }))), 0)
        assert.deepEqual(
            state().nonoBreakProgress,
            counted,
            'retry and hits during the same full Break do not recount it',
        )
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(state().nonoBreakProgress.total, String(targetCount))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
