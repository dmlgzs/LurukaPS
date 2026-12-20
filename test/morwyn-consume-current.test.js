import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { advanceNativeCountWindow } from '../src/native-count-window.js'
import signatures from '../configs/morwyn-consume-sources.json' with { type: 'json' }

test('shared native window weights confirmed debits and retains the inclusive table boundary', () => {
    const config = {
        windows: new Map([[15, new Set([8])]]),
        capacity: 8,
        maxMillis: 15000n,
        samples: new Array(6).fill('1000'),
        best: { 15: 6 },
    }
    const exact = advanceNativeCountWindow(config, 16000n, 2)
    assert.equal(exact.best[15], 8)
    assert.equal(exact.notify, true)
    assert.equal(exact.samples.length, 8)
    const late = advanceNativeCountWindow(config, 16001n, 2)
    assert.equal(late.best[15], 6)
    assert.equal(late.notify, false)
    assert.deepEqual(late.samples, ['16001', '16001'])
    assert.equal(config.samples.length, 6, 'calculation never edits the committed samples')
})

test('Morwyn requires a linked real debit, ignores mirrors, bounds time, and rolls back a split-report milestone', () => {
    const f = petModelFixture('morwyn-consume-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        total = () => state().morwynConsumeProgress?.best[15] ?? 0,
        disk = () => committedPlayer(f.store, f.session.id),
        goal = 5030051,
        native = (n) => String((BigInt(f.session.id) << 32n) | BigInt(n)),
        uid = (n) => native((30000 << 16) + n),
        poolUid = uid(1),
        mirrorUid = uid(2),
        player = String((24n << 56n) | BigInt(f.session.id)),
        signature = signatures.direct.find((row) => row.elementId === 109001360)
    let hero,
        serial = 100,
        ms = 1800000001000
    f.game.clock = () => Math.floor(ms / 1000)
    f.game.arenaClockMs = () => ms
    const pool = (layer, op = 3, mirror = false) => ({
        uid: mirror ? mirrorUid : poolUid,
        target: mirror ? hero : player,
        op,
        config: 250,
        layer,
    })
    const source = (overrides = {}) => ({
        uid: uid(++serial),
        target: hero,
        op: 1,
        config: 109001360,
        skill: 10900113,
        playerIndex: 0,
        behavior: signature.behaviorId,
        type: 1,
        related: native(++serial),
        index: native(++serial),
        ...overrides,
    })
    const child = (parent, overrides = {}) => ({
        uid: uid(++serial),
        target: hero,
        op: 1,
        config: 407,
        skill: parent.skill,
        playerIndex: 0,
        behavior: parent.config,
        type: 2,
        related: parent.index,
        index: native(++serial),
        ...overrides,
    })
    const report = (...events) => {
        const dictionary = [],
            ref = (v) => {
                const text = String(v)
                if (!dictionary.includes(text)) dictionary.push(text)
                return String(dictionary.indexOf(text) + 1)
            }
        return f.call('BattleInfoReduce', {
            base_time: String(ms),
            uint64_dic: dictionary,
            battle_info: events.map((e) => ({
                element_info: {
                    op: e.op,
                    tar_id: ref(e.target),
                    uniqueId: ref(e.uid),
                    ...([1, 7, 10].includes(e.op)
                        ? {
                              buff: {
                                  cfg_id: Number(ref(e.config)),
                                  layer: e.layer ?? 1,
                                  begin_time: '0',
                                  attacker_id: ref(hero),
                                  executor_id: ref(e.target),
                                  source_id: ref(hero),
                                  creator_id: ref(hero),
                                  from_type: 1,
                                  from_params: e.skill ?? 10900112,
                                  skill_index: e.playerIndex ?? 0,
                                  // Ordinary single-player reports carry no AttributeEntry9.
                                  entrys: [],
                              },
                          }
                        : e.op === 3
                          ? { buff: { layer: e.layer } }
                          : {}),
                    ...(e.index
                        ? {
                              verify_info: {
                                  battle_index: e.index,
                                  related_index: ref(e.related),
                                  source_type: e.type,
                                  source_id: String(e.behavior),
                                  op_time: '0',
                              },
                          }
                        : {}),
                },
            })),
        })
    }
    try {
        assert.equal(f.store.layoutVersion, 5)
        assert.equal(signature.wireSkillIndex, 0)
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [109001, 107002] })
            hero = s.player.heros_info.heros.find((h) => h.conf_id === 109001).guid
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.control = hero
            group.heros = [{ hero_id: hero, pet_id: '0' }]
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        report(pool(5, 1), pool(5, 1, true))
        report(pool(4))
        assert.equal(total(), 0, 'an arbitrary resource loss is not Morwyn consumption')
        report(source(), pool(3))
        assert.equal(total(), 0, 'a planned source without its real407 child is not confirmation')
        const unrelated = source()
        report(unrelated, child(unrelated, { related: native(serial + 1000) }), pool(2))
        assert.equal(total(), 0, 'an unlinked immune action cannot lend its debit to the source')
        report(pool(5))
        const stopped = source()
        report(stopped)
        report({ uid: stopped.uid, target: hero, op: 2 }, child(stopped), pool(3))
        assert.equal(total(), 0, 'a freed source cannot wait for an unrelated later debit')
        report(pool(5))
        const interrupted = source()
        report(interrupted, child(interrupted))
        f.call('SkillStart', {
            unit_id: hero,
            skill: { skill_id: 10900101 },
            op_time: String(ms),
            verify_info: {
                battle_index: native(++serial),
                op_time: String(ms),
                related_index: '0',
                source_type: 0,
                source_id: '0',
            },
        })
        assert.equal(state().combat.morwynConsumeRuntime.pending, null)
        report(pool(3))
        assert.equal(total(), 0, 'a new accepted skill flushes an unconfirmed earlier source')
        report(pool(5), pool(5, 3, true))
        const first = source()
        report(first, child(first))
        const saved = disk()
        report(first, pool(3, 3, true))
        assert.equal(total(), 0, 'source retries preserve the pending proof while a HUD mirror is never counted')
        report(pool(3))
        assert.equal(total(), 2)
        assert.deepEqual(disk(), saved, 'ordinary consumption retains deferred persistence')
        report(pool(3), first, child(first), pool(3))
        assert.equal(total(), 2, 'absolute snapshots and already credited native sources do not recount')
        ms += 15001
        report(pool(5))
        const second = source()
        report(second, child(second), pool(3))
        assert.equal(total(), 2, 'consumption outside15 seconds cannot join the earlier sequence')
        report(pool(5))
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted near-target timing checkpoint; no historical replay or reward is invented.
            const old = s.morwynConsumeProgress
            s.morwynConsumeProgress = {
                ...old,
                best: { 15: 6 },
                samples: new Array(6).fill(String(ms)),
                lastTime: String(ms),
            }
        })
        const final = source()
        report(final, child(final))
        assert(state().combat.morwynConsumeRuntime.pending.armed)
        const before = state(),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((r) => r.id === goal && r.count[0] === 8)) {
                intercepted = true
                throw Error('morwyn-window-notice-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => report(pool(3)), /morwyn-window-notice-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = report(pool(3))
        assert.equal(total(), 8)
        assert(
            packets.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((r) => r.id === goal),
            ),
        )
        assert.equal(disk().persisted.morwynConsumeProgress.best[15], 8)
        report(final, child(final), pool(3))
        assert.equal(total(), 8)
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(total(), 8)
        assert(state().achievements.entries[goal].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
