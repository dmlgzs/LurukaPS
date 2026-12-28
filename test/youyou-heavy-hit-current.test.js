import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import policy from '../configs/youyou-heavy-hit-policy.json' with { type: 'json' }
import sources from '../configs/youyou-heavy-hit-sources.json' with { type: 'json' }
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import {
    qualifyCurrentCombatWorld,
    fundCurrentCombatActors,
    currentFixedGroup,
} from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { youyouHeavyHitValue } from '../src/youyou-heavy-hit-progress.js'

test('approved5C keeps its user reason and current two heavy roots, two created items and six direct hit routes', () => {
    assert.equal(policy.selectedOption, 'C')
    assert.equal(policy.selectionReason, '更快一点达成')
    assert(policy.TODO.some((text) => text.includes('更快一点达成')))
    assert.deepEqual(sources.heavySkills, [10100310, 10100341])
    assert.equal(sources.routes.length, 6)
    assert.equal(sources.createdItems.length, 2)
    assert(sources.routes.every((row) => row.damageType === 2))
    assert(
        sources.excluded.some((row) => row.config === 152),
        'an elemental follow-up is not an independent heavy hit',
    )
})
function fixture(name, file) {
    const old = process.env.LURUKAPS_TEST_LAYOUT
    process.env.LURUKAPS_TEST_LAYOUT = '5'
    try {
        return petModelFixture(name, file)
    } finally {
        if (old === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = old
    }
}
test('v5 qualified heavy hits count each native row, follow current marker order and registered creators, and commit500 atomically', () => {
    const name = 'youyou-heavy-hit-current',
        directory = fs.mkdtempSync(fileURLToPath(new URL('../../work/youyou-heavy-hit-', import.meta.url))),
        file = directory + '/private.sqlite'
    let f = fixture(name, file),
        ms = 1800000000000,
        sequence = 0,
        uid = 300000,
        create = 0
    const clock = () => {
            f.game.clock = () => Math.floor(ms / 1000)
            f.game.arenaClockMs = () => ms
        },
        state = () => f.state(),
        total = () => youyouHeavyHitValue(f.tables, state(), [16058, 500]),
        saved = () => committedPlayer(f.store, f.session.id)
    clock()
    try {
        assert.equal(f.store.layoutVersion, 5)
        assert(achievementCatalogue(f.tables).rules.get(5030057).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [101003, 107002] })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 101003),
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
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 101003),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            group = currentFixedGroup(f.tables, state(), { minSlots: 2 }),
            targets = group.ids.slice(0, 2),
            point = group.row.position.split('|').map((v) => Math.round(Number(v) * 100)),
            markers = new Map()
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero.guid, info: { pos: { x: point[0], y: point[1], z: point[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [group.ids[0]] })
        function frame(actions) {
            const dictionary = [],
                positions = new Map(),
                rows = [],
                key = (value) => {
                    value = String(value)
                    if (!positions.has(value)) {
                        dictionary.push(value)
                        positions.set(value, dictionary.length)
                    }
                    return positions.get(value)
                }
            for (const action of actions) {
                const target = action.target ?? targets[0],
                    actor = action.actor ?? hero.guid
                if (action.kind === 'marker') {
                    const id = String(++uid)
                    markers.set(target, id)
                    rows.push({
                        element_info: {
                            op: action.op ?? 1,
                            tar_id: String(key(target)),
                            uniqueId: String(key(id)),
                            buff: {
                                cfg_id: key(101003079),
                                layer: action.layer ?? 1,
                                attacker_id: String(key(actor)),
                                executor_id: String(key(target)),
                                source_id: String(key(actor)),
                                creator_id: String(key(actor)),
                                from_type: 1,
                                from_params: 10100312,
                                begin_time: '0',
                            },
                            verify_info: { source_type: 1, op_time: '0' },
                        },
                    })
                } else if (action.kind === 'remove-marker') {
                    rows.push({
                        element_info: {
                            op: 2,
                            tar_id: String(key(target)),
                            uniqueId: String(key(markers.get(target))),
                        },
                    })
                } else {
                    const id = String(++uid),
                        skill = action.skill ?? 10100310,
                        config = action.config ?? 101003066,
                        creator = action.creator ?? actor,
                        source = action.source ?? actor
                    rows.push({
                        element_info: {
                            op: 1,
                            tar_id: String(key(target)),
                            uniqueId: String(key(id)),
                            buff: {
                                cfg_id: key(config),
                                attacker_id: String(key(actor)),
                                executor_id: String(key(target)),
                                source_id: String(key(source)),
                                creator_id: String(key(creator)),
                                from_type: 1,
                                from_params: skill,
                                begin_time: '0',
                            },
                            verify_info: { source_type: 1, op_time: '0' },
                        },
                    })
                    rows.push({
                        hurt_info: {
                            from_id: String(key(actor)),
                            tar_id: String(key(target)),
                            skill_id: key(skill),
                            element_uniqueId: String(key(id)),
                            hp_change: 0,
                            dmg_inc_id: ++sequence,
                        },
                    })
                }
            }
            return { base_time: String(++ms), uint64_dic: dictionary, battle_info: rows }
        }
        const send = (actions) => f.call('BattleInfoReduce', frame(actions))
        send([{ kind: 'hit' }])
        assert.equal(total(), 0)
        send([{ kind: 'marker', op: 7 }, { kind: 'hit' }])
        assert.equal(total(), 0, 'incoming Combine is not an active marker receiver')
        send([{ kind: 'marker', layer: 0 }, { kind: 'hit' }])
        assert.equal(total(), 0)
        send([
            { kind: 'marker', target: targets[0] },
            { kind: 'marker', target: targets[1] },
        ])
        const batch = frame([
            { kind: 'hit', target: targets[0] },
            { kind: 'hit', target: targets[0] },
            { kind: 'hit', target: targets[0] },
            { kind: 'hit', target: targets[1] },
            { kind: 'hit', target: targets[1] },
            { kind: 'hit', target: targets[1] },
        ])
        f.call('BattleInfoReduce', batch)
        assert.equal(total(), 6, 'two marked enemies and three hits each is6 underC, not1or2')
        assert.equal(state().youyouHeavyHitProgress.revision, 1, 'one aggregate write for the report')
        f.call('BattleInfoReduce', batch)
        assert.equal(total(), 6, 'native damage receipt rejects a repeated hit')
        send([{ kind: 'hit' }, { kind: 'remove-marker' }, { kind: 'hit' }])
        assert.equal(total(), 7, 'Del withoutcfg invalidates cached marker presence before the next hit')
        send([{ kind: 'marker' }, { kind: 'hit', skill: 10100341, config: 101003017 }])
        assert.equal(total(), 8, 'second heavy form uses its actual shared damage definition')
        send([
            { kind: 'hit', skill: 10100301, config: 101003017 },
            { kind: 'hit', actor: other.guid },
        ])
        assert.equal(total(), 8, 'normal use of a shared definition and another hero do not count')
        const spawned = f.call('CreateSummon', {
                unit_id: hero.guid,
                summon_info: { summon_type: 2, config_id: 480125, skill_id: 10100341, lv: 1, unit_id: '0' },
                verify_info: { battle_index: String(++create) },
            }),
            created = f.protocol.byName.get('SCProtoCreateSummon'),
            item = f.protocol.decode(created.rsp, spawned.find((p) => p.id === created.id).payload).unit_id
        send([{ kind: 'hit', actor: item, skill: 48012501, config: 101003111 }])
        assert.equal(total(), 9)
        send([{ kind: 'hit', creator: item, skill: 48012501, config: 101003111 }])
        assert.equal(total(), 10, 'a distinct registered creator survives when final damage resolves to the hero')
        assert(Object.values(state().combat.breakDamageElements).some((row) => row.creator === item))
        send([{ kind: 'hit', actor: other.guid, creator: item, skill: 48012501, config: 101003111 }])
        assert.equal(total(), 10, 'inconsistent actor and owner chain is not credited')
        f.store.transact(f.session.id, 0, (s) => {
            s.youyouHeavyHitProgress = { ...s.youyouHeavyHitProgress, total: '499' }
        })
        const last = frame([{ kind: 'hit' }]),
            before = structuredClone(state()),
            disk = saved(),
            pending = f.store.pending.get(f.session.id),
            encode = f.protocol.encode,
            sync = f.protocol.byName.get('CSProtoAchievementSync')
        let seen = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === sync.rsp && data.achievements.some((r) => r.id === 5030057 && r.count[0] === 500)) {
                seen = true
                throw Error('youyou-heavy-codec')
            }
            return encode.call(this, type, data, ...args)
        }
        try {
            assert.throws(() => f.call('BattleInfoReduce', last), /youyou-heavy-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert(seen)
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.store.db.exec(
            "CREATE TRIGGER fail_youyou_heavy BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'youyou-heavy-sql'); END",
        )
        try {
            assert.throws(() => f.call('BattleInfoReduce', last), /youyou-heavy-sql/)
        } finally {
            f.store.db.exec('DROP TRIGGER fail_youyou_heavy')
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        f.call('BattleInfoReduce', last)
        assert.equal(total(), 500)
        assert.equal(saved().persisted.youyouHeavyHitProgress.total, '500')
        f.call('BattleInfoReduce', last)
        assert.equal(total(), 500)
        f.call('AchievementReward', { u32: 5030057 })
        assert(state().achievements.entries[5030057].claimed)
        f.store.close()
        f = fixture(name, file)
        clock()
        assert.equal(total(), 500)
        assert(state().achievements.entries[5030057].claimed)
    } finally {
        f.store.close()
    }
})
