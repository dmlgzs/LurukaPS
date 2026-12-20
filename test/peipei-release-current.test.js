import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { findEffect, forkCombatJournal, writeEffect, effectRecord } from '../src/damage-journal.js'

test('effect presence lookup keeps native blocks private and excludes inherited compatibility records', () => {
    const keys = Array.from({ length: 64 }, (_, i) => String(4294967296n + BigInt(i + 1))),
        base = { elements: Object.fromEntries(keys.map((key, i) => [key, { uniqueId: key, index: i }])) },
        fork = forkCombatJournal(base, false, true)
    let inspected = 0
    const first = findEffect(fork, (row) => {
        inspected++
        return row.index === 0
    })
    assert.equal(first.uniqueId, keys[0])
    assert.equal(inspected, 1)
    // Without a cursor this call requires the native block path; an accidental
    // materialization during the read would instead enter the legacy writer.
    writeEffect(fork, keys[0], { ...first, index: 100 })
    assert.equal(effectRecord(fork, keys[0]).index, 100)
    assert.equal(base.elements[keys[0]].index, 0)
    const rows = Object.assign(Object.create({ inherited: { index: -1 } }), { own: { index: 7 } })
    assert.equal(findEffect({ elements: rows }, () => true).index, 7)
})

test('current Peipei releases require an active receiver and remember nonqualifying starts before buff changes', () => {
    const f = petModelFixture('peipei-release-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        total = () => state().peipeiReleaseProgress?.counts[16069] ?? '0',
        disk = () => committedPlayer(f.store, f.session.id),
        goal = 5030068,
        clock = '1800000001000',
        native = (n) => String((BigInt(f.session.id) << 32n) | BigInt(n)),
        live = native(6553601),
        incoming = native(6553602),
        empty = native(6553603)
    let hero
    const start = (n, skill = 10100843) => ({
        unit_id: hero,
        skill: { skill_id: skill },
        op_time: clock,
        verify_info: { battle_index: native(n), related_index: '0', op_time: clock, source_type: 0, source_id: '0' },
    })
    const element = (uid, op, layer = 1) =>
        f.call('BattleInfoReduce', {
            base_time: clock,
            uint64_dic: [hero, '101008038', uid],
            battle_info: [
                {
                    element_info: {
                        op,
                        tar_id: '1',
                        uniqueId: '3',
                        ...([1, 7, 10].includes(op)
                            ? {
                                  buff: {
                                      cfg_id: 2,
                                      attacker_id: '1',
                                      executor_id: '1',
                                      source_id: '1',
                                      creator_id: '1',
                                      from_type: 1,
                                      from_params: 10100812,
                                      begin_time: '0',
                                      ...(layer === null ? {} : { layer }),
                                  },
                              }
                            : op === 3
                              ? { buff: { layer } }
                              : {}),
                    },
                },
            ],
        })
    try {
        assert.equal(f.store.layoutVersion, 5, 'this protocol check explicitly runs the current storage layout')
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [101008, 107002] })
            hero = s.player.heros_info.heros.find((row) => row.conf_id === 101008).guid
            const manager = activeFormationManager(s),
                group = manager.groups.find((row) => row.id === manager.cur_group)
            group.control = hero
            group.heros = [{ hero_id: hero, pet_id: '0' }]
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const unqualified = start(1)
        f.call('SkillStart', unqualified)
        assert.equal(total(), '0')
        element(incoming, 7)
        f.call('SkillStart', start(2))
        assert.equal(total(), '0', 'a temporary incoming Combine cannot create active buff presence')
        element(empty, 1, null)
        f.call('SkillStart', start(3))
        assert.equal(total(), '0', 'an omitted native layer field is zero, not an implicit positive layer')
        element(empty, 2)
        element(live, 1)
        f.call('SkillStart', unqualified)
        assert.equal(total(), '0', 'an old nonqualifying release cannot qualify when replayed after gaining the buff')
        f.call('SkillStart', start(4, 10100842))
        assert.equal(total(), '0', 'charging is not releasing')
        const saved = disk(),
            first = start(5)
        f.call('SkillStart', first)
        assert.equal(total(), '1')
        assert.deepEqual(disk(), saved, 'ordinary releases retain the original deferred save cadence')
        f.call('SkillStart', first)
        assert.equal(total(), '1')
        element(live, 3, 0)
        f.call('SkillStart', start(6))
        assert.equal(total(), '1', 'zero layers cannot satisfy the native selector')
        element(live, 3, 1)
        f.call('SkillStart', start(7))
        assert.equal(total(), '2')
        element(live, 2)
        f.call('SkillStart', start(8))
        assert.equal(total(), '2', 'removing the actual receiver ends presence even if an old incoming row remains')
        element(live, 1)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted near-target checkpoint, not a replay of one hundred casts.
            s.peipeiReleaseProgress = { ...s.peipeiReleaseProgress, counts: { 16069: '99' } }
        })
        const request = start(9),
            before = state(),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === 100)) {
                intercepted = true
                throw Error('peipei-release-notice-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('SkillStart', request), /peipei-release-notice-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = f.call('SkillStart', request)
        assert.equal(total(), '100')
        assert(
            packets.some(
                (p) =>
                    p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((row) => row.id === goal),
            ),
        )
        assert.equal(disk().persisted.peipeiReleaseProgress.counts[16069], '100', 'milestone commits before success')
        f.call('SkillStart', request)
        assert.equal(total(), '100')
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(total(), '100')
        assert(state().achievements.entries[goal].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
