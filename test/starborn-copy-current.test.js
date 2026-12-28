import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { starbornCopyValue } from '../src/starborn-copy-progress.js'
import policy from '../configs/starborn-copy-policy.json' with { type: 'json' }
import sources from '../configs/starborn-copy-sources.json' with { type: 'json' }

test('approved4A binds both configured avatars to actual copy roots and nine real Stack receivers', () => {
    assert.equal(policy.selectedOption, 'A')
    assert.equal(policy.officiallyVerified, false)
    assert.deepEqual(
        sources.direct.map((r) => [r.hero, r.skill, r.behavior]),
        [
            [199001, 19900112, -1226408973],
            [199002, 19900212, 360099505],
        ],
    )
    assert.deepEqual(
        sources.receivers.map((r) => r.id).sort((a, b) => a - b),
        [150, 250, 350, 450, 550, 650, 750, 850, 950],
    )
    assert(sources.receivers.every((r) => r.maximum === 5))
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
test('v5 direct gains and full-stack random results count actual distinct attributes, preserve scope and commit the ninth atomically', () => {
    const name = 'starborn-copy-current',
        directory = fs.mkdtempSync(fileURLToPath(new URL('../../work/starborn-copy-', import.meta.url))),
        file = directory + '/private.sqlite',
        goal = 5030050
    let f = fixture(name, file),
        ms = 1800000001000,
        serial = 200,
        hero,
        male,
        other
    const clock = () => {
            f.game.clock = () => Math.floor(ms / 1000)
            f.game.arenaClockMs = () => ms
        },
        state = () => f.state(),
        total = () => starbornCopyValue(f.tables, state(), [16051, 9]),
        disk = () => committedPlayer(f.store, f.session.id),
        native = (n) => String((BigInt(f.session.id) << 32n) | BigInt(n)),
        uid = () => native((31000 << 16) + ++serial),
        player = () => String(f.session.id),
        canonical = () => String((24n << 56n) | BigInt(f.session.id)),
        root = (actor = hero, overrides = {}) => {
            const r = sources.direct.find((s) => s.hero === (actor === male ? 199002 : 199001))
            return {
                uid: uid(),
                target: actor,
                actor,
                config: r.element,
                op: 1,
                skill: r.skill,
                behavior: r.behavior,
                type: 1,
                index: native(++serial),
                related: native(serial - 1),
                ...overrides,
            }
        },
        overflow = (p, overrides = {}) => ({
            uid: uid(),
            target: p.actor,
            actor: p.actor,
            config: 199001261,
            op: 1,
            skill: p.skill,
            behavior: 199001260,
            type: 2,
            index: native(++serial),
            related: p.index,
            ...overrides,
        }),
        result = (p, config, op = 7, overrides = {}) => ({
            uid: uid(),
            target: player(),
            actor: p.actor,
            config,
            op,
            skill: p.skill,
            behavior: 199001260,
            type: 2,
            index: native(++serial),
            related: p.index,
            ...overrides,
        }),
        receiver = (config, layer, target = player()) => ({
            uid: uid(),
            target,
            actor: other,
            config,
            layer,
            op: 1,
            skill: 10700212,
        }),
        change = (r, layer) => ({ uid: r.uid, target: r.target, config: r.config, layer, op: 3 }),
        frame = (...events) => {
            const dictionary = [],
                positions = new Map(),
                ref = (v) => {
                    v = String(v ?? 0)
                    if (!positions.has(v)) {
                        dictionary.push(v)
                        positions.set(v, dictionary.length)
                    }
                    return String(positions.get(v))
                }
            return {
                base_time: String(++ms),
                uint64_dic: dictionary,
                battle_info: events.map((e) => ({
                    element_info: {
                        op: e.op,
                        tar_id: ref(e.target),
                        uniqueId: ref(e.uid),
                        ...([1, 7].includes(e.op)
                            ? {
                                  buff: {
                                      cfg_id: Number(ref(e.config)),
                                      layer: e.layer ?? 1,
                                      begin_time: '0',
                                      attacker_id: ref(e.actor),
                                      executor_id: ref(e.target),
                                      source_id: ref(e.source ?? e.actor),
                                      creator_id: ref(e.actor),
                                      from_type: 1,
                                      from_params: e.skill ?? 0,
                                      skill_index: 0,
                                  },
                              }
                            : e.op === 3
                              ? { buff: { layer: e.layer } }
                              : {}),
                        ...(e.index
                            ? {
                                  verify_info: {
                                      battle_index: e.index,
                                      related_index: ref(e.related ?? '0'),
                                      source_type: e.type,
                                      source_id: String(e.behavior ?? 0),
                                      op_time: String(e.offset ?? 0),
                                  },
                              }
                            : {}),
                    },
                })),
            }
        },
        report = (...events) => f.call('BattleInfoReduce', frame(...events))
    clock()
    try {
        assert.equal(f.store.layoutVersion, 5)
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [199001, 199002, 107002] })
            hero = s.player.heros_info.heros.find((h) => h.conf_id === 199001).guid
            male = s.player.heros_info.heros.find((h) => h.conf_id === 199002).guid
            other = s.player.heros_info.heros.find((h) => h.conf_id === 107002).guid
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.control = hero
            group.heros = [hero, male, other].map((id) => ({ hero_id: id, pet_id: '0' }))
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const fire = receiver(150, 1),
            dark = receiver(450, 5)
        report(fire, dark)
        assert.equal(total(), 0, 'existing marks and ordinary additions never backfill copied kinds')
        const first = root()
        report(first)
        assert.equal(total(), 0, 'copy root alone has no result')
        report(result(first, 150))
        assert.equal(total(), 0, 'incoming Combine alone does not establish a gain')
        report(change(fire, 2), change(fire, 2))
        assert.equal(total(), 1, 'split-report canonical receiver gain counts once')
        report(first, result(first, 150), change(fire, 3))
        assert.equal(total(), 1, 'source replay does not re-arm a finished copy')
        const full = root(),
            child = overflow(full),
            random = result(full, 350, 1, { skill: 0, related: '0', offset: 0 })
        full.offset = 3
        child.offset = 2
        report(full, child, random, result(full, 450), change(dark, 6), change(dark, 5))
        assert.equal(total(), 2)
        assert.equal(
            state().starbornCopyProgress.mask,
            5,
            'actual ice counts; original full dark and6-to5 overflow do not',
        )
        report(child, result(full, 550, 1, { skill: 0, related: '0' }))
        assert.equal(total(), 2, 'replaying261 cannot lend a second random result to the same copy')
        const noChild = root()
        report(noChild, result(noChild, 650, 1, { skill: 0, related: '0' }))
        assert.equal(total(), 2, 'random-shaped result without its related261 is insufficient')
        const mirrors = root()
        report(
            mirrors,
            result(mirrors, 750, 1, { target: hero }),
            result(mirrors, 750, 1, { target: String(Number(f.session.id) + 1) }),
        )
        assert.equal(total(), 2, 'hero HUD and another account container are not the owned receiver')
        const maleRoot = root(male),
            actual = result(maleRoot, 850, 1)
        report(maleRoot, actual)
        assert.equal(total(), 3, 'male current behavior is derived separately, sharing the same kind ledger')
        const interrupted = root()
        report(interrupted, overflow(interrupted))
        f.call('SkillStart', {
            unit_id: hero,
            skill: { skill_id: 19900101 },
            op_time: String(ms),
            verify_info: {
                battle_index: native(++serial),
                related_index: '0',
                source_type: 0,
                source_id: '0',
                op_time: String(ms),
            },
        })
        assert.equal(state().combat.starbornCopyRuntime.pending, null)
        report(result(interrupted, 950, 1, { skill: 0, related: '0' }))
        assert.equal(total(), 3, 'a later cast cannot borrow the previous random branch')
        const otherRoot = root(other)
        report(otherRoot, result(otherRoot, 950, 1))
        assert.equal(total(), 3, 'another hero cannot use an avatar copy signature')
        const scoped = root()
        report(scoped)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.eventEpoch = (s.world.eventEpoch ?? 0) + 1
        })
        report(result(scoped, 950, 1))
        assert.equal(total(), 3, 'scene-generation change invalidates pending copy attribution')
        const freed = root()
        report(freed, { uid: freed.uid, target: hero, op: 2 }, result(freed, 950, 1))
        assert.equal(total(), 3, 'a released root cannot lend its result to a later addition')
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted eight-kind checkpoint for the real ninth-kind transaction, not a history migration.
            s.starbornCopyProgress = { ...s.starbornCopyProgress, mask: 255 }
        })
        const last = root(),
            packet = frame(last, result(last, 950, 1, { target: canonical() })),
            before = structuredClone(state()),
            saved = disk(),
            pending = f.store.pending.get(f.session.id),
            encode = f.protocol.encode,
            sync = f.protocol.byName.get('CSProtoAchievementSync')
        let seen = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === sync.rsp && data.achievements.some((r) => r.id === goal && r.count[0] === 9)) {
                seen = true
                throw Error('starborn-copy-codec')
            }
            return encode.call(this, type, data, ...args)
        }
        try {
            assert.throws(() => f.call('BattleInfoReduce', packet), /starborn-copy-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert(seen)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.store.db.exec(
            "CREATE TRIGGER fail_starborn BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'starborn-copy-sql'); END",
        )
        try {
            assert.throws(() => f.call('BattleInfoReduce', packet), /starborn-copy-sql/)
        } finally {
            f.store.db.exec('DROP TRIGGER fail_starborn')
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        f.call('BattleInfoReduce', packet)
        assert.equal(total(), 9)
        assert.equal(disk().persisted.starbornCopyProgress.mask, 511)
        f.call('BattleInfoReduce', packet)
        assert.equal(total(), 9)
        f.call('AchievementReward', { u32: goal })
        assert(state().achievements.entries[goal].claimed)
        f.store.close()
        f = fixture(name, file)
        clock()
        assert.equal(total(), 9)
        assert(state().achievements.entries[goal].claimed)
    } finally {
        f.store.close()
    }
})
