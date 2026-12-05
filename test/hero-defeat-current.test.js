import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { achievementCatalogue } from '../src/achievements.js'
import { evaluateCurrentFinishCondition } from '../src/finish-condition-service.js'
import { recordHeroDefeat, heroDefeatValue } from '../src/hero-defeat-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('accepted current enemy damage counts an active permanent hero death once and applies table OR per enemy across revival, rollback and cold login', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hero-defeat-current-')),
        file = path.join(dir, 'private.sqlite'),
        name = 'hero-defeat-current'
    let f = petModelFixture(name, file),
        control,
        victim,
        sources
    const A = 300071,
        B = 320010,
        now = 1800000000,
        savedHero = (id) => f.state().player.heros_info.battle_infos.find((r) => r.hero_id === id),
        count = (enemy) => f.state().heroDefeatProgress?.counts[enemy] ?? 0,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        hit = (index, source = sources.get(A), values = {}) =>
            f.call('BattleInfoReduce', {
                base_time: String(now * 1000 + index),
                uint64_dic: [source.id, victim],
                battle_info: [
                    { hurt_info: { from_id: '1', tar_id: '2', dmg_inc_id: index, hp_change: -1000000, ...values } },
                ],
            }),
        revive = () => f.call('ReviveHero', { hero_uuid: victim, revive_val: 100 }),
        entry = (id) => f.state().achievements.entries[id]
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [107002] })
            control = s.player.group_mgrs.find((m) => m.type === 1).groups[0].control
            victim = s.player.heros_info.heros.find((h) => h.conf_id === 107002 && h.guid !== control).guid
            sources = new Map()
            for (const row of f.tables.get('worldmap_100')) {
                if (
                    f.tables.find('world_spawner', row.spawnerId)?.objectType !== 50 ||
                    row.appearCond ||
                    row.disappearCond
                )
                    continue
                const group = f.tables.find('world_enemy_group', row.expandId),
                    packs = String(group?.enemyList ?? '')
                        .split('|')
                        .filter(Boolean)
                if (packs.length !== 1 || group.displayCount < 1) continue
                const id = ((3n << 56n) | BigInt(row.id)).toString(),
                    definition = enemyDefinition(f.tables, s, id)
                if (definition && [A, B].includes(definition.config_id) && !sources.has(definition.config_id))
                    sources.set(definition.config_id, { id, definition })
                if (sources.size === 2) break
            }
        })
        assert.equal(sources.size, 2)
        f.call('QuickChangeGroupInfo', {
            type: 1,
            id: 1,
            infos: [control, victim].map((hero_guid) => ({ hero_guid, pet_guid: '0' })),
        })
        const model = achievementCatalogue(f.tables),
            goals = f.tables.get('achievement').filter((r) => r.finishCondition.includes('15019#')),
            first = goals.find((r) => r.param === 1),
            fifth = goals.find((r) => r.param === 5)
        assert.equal(goals.length, 2)
        assert(goals.every((r) => model.rules.get(r.id).supported))
        assert.equal(f.tables.find('enemy', 310846), undefined)
        assert.equal(heroDefeatValue(f.tables, f.state(), [15019, 310846, 1]), 0)
        assert.equal(f.state().heroDefeatProgress, undefined, 'reading an unavailable selector creates no history')
        const initialHp = savedHero(victim).hp,
            initialSp = savedHero(victim).sp
        assert(initialHp > 0 && savedHero(control).hp > 0)
        hit(1, sources.get(A), { hp_change: 0, cur_hp: 0 })
        assert.equal(savedHero(victim).hp, initialHp)
        assert.equal(count(A), 0, 'a client zero-HP snapshot is not a death')
        const before = f.state(),
            disk = sql(),
            encode = f.protocol.encode,
            sync = f.protocol.byName.get('CSProtoAchievementSync')
        let intercepted = false
        f.protocol.encode = function (type, ...args) {
            if (type === sync.rsp) {
                intercepted = true
                throw Error('hero-defeat-codec')
            }
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => hit(2), /hero-defeat-codec/)
            assert(intercepted)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const frames = hit(2)
        assert.equal(savedHero(victim).hp, 0)
        assert.equal(savedHero(victim).sp, initialSp)
        assert(savedHero(control).hp > 0, 'one non-controlled formation hero counts without a full-party wipe')
        assert.equal(count(A), 1)
        assert.equal(f.state().heroDefeatProgress.last.source_id, sources.get(A).id)
        assert.equal(f.state().heroDefeatProgress.last.hero_id, victim)
        assert(entry(first.id).finishTime > 0)
        assert(!entry(fifth.id)?.finishTime)
        assert(frames.findIndex((p) => p.id === 10706) >= 0)
        assert(
            frames.findIndex((p) => p.id === 10706) < frames.findIndex((p) => p.id === sync.id),
            'the existing authoritative hurt notification is retained before the new achievement delta',
        )
        assert(!frames.some((p) => p.id === 10705), 'current10705 has no response schema; do not fabricate an ACK')
        assert.equal(
            JSON.parse(sql().state).heroDefeatProgress.counts[A],
            1,
            'a fatal source commits with its original battle transaction',
        )
        hit(2)
        hit(3)
        assert.equal(count(A), 1, 'replays and further damage to a zero-HP hero do not add deaths')
        f.call('AchievementReward', { u32: first.id })
        revive()
        const revivedHp = savedHero(victim).hp
        assert(revivedHp > 0)
        assert.equal(count(A), 1, 'revival itself is not a defeat')
        hit(2)
        assert.equal(
            savedHero(victim).hp,
            revivedHp,
            'the old accepted damage index is still deduplicated after revival',
        )
        assert.equal(count(A), 1)
        const probe = (changes) => {
            const state = structuredClone(f.state())
            changes(state)
            assert.equal(
                recordHeroDefeat(
                    { tables: f.tables, state, now },
                    {
                        heroId: victim,
                        definition: sources.get(A).definition,
                        hurt: { from_id: sources.get(A).id, hp_change: -100 },
                        previousHp: 100,
                        hp: 0,
                    },
                ),
                false,
            )
            assert.equal(state.heroDefeatProgress.counts[A], 1)
        }
        probe((s) => {
            s.player.heros_info.heros.find((h) => h.guid === victim).trial = true
        })
        probe((s) => {
            s.player.heros_info.heros.find((h) => h.guid === victim).guid = (
                (1n << 56n) |
                (107002n << 32n) |
                BigInt(f.session.id + 1)
            ).toString()
        })
        probe((s) => {
            const group = s.player.group_mgrs.find((m) => m.type === 1).groups[0]
            group.heros = group.heros.filter((r) => r.hero_id !== victim)
        })
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted per-configuration historical checkpoint; not five fights,
            // a combined total, old downed-state backfill or a chapter replay.
            s.heroDefeatProgress = { version: 1, counts: { [A]: 3, [B]: 2 }, revision: 5 }
        })
        const evaluated = evaluateCurrentFinishCondition(model.rules.get(fifth.id).conditionProgram, {
            tables: f.tables,
            state: f.state(),
            now,
        })
        assert.equal(evaluated.value, 3)
        assert.equal(
            evaluated.complete,
            false,
            'three of one enemy and two of another do not satisfy any single threshold5',
        )
        assert.throws(() => f.call('AchievementReward', { u32: fifth.id }), { code: ErrorCode.AchievementIsRunning })
        hit(4, sources.get(B))
        assert.equal(count(B), 3)
        assert.equal(count(A), 3)
        assert(!entry(fifth.id)?.finishTime)
        revive()
        hit(5)
        assert.equal(count(A), 4)
        assert(!entry(fifth.id)?.finishTime)
        revive()
        hit(6)
        assert.equal(count(A), 5)
        assert.equal(count(B), 3)
        assert(entry(fifth.id).finishTime > 0)
        f.call('AchievementReward', { u32: fifth.id })
        const terminal = structuredClone([entry(first.id), entry(fifth.id)]),
            bag = structuredClone(f.state().player.sbag_infos)
        f.call('AchievementReward', { u32: fifth.id })
        assert.deepEqual(f.state().player.sbag_infos, bag)
        f.store.close()
        f = petModelFixture(name, file)
        assert.equal(count(A), 5)
        assert.deepEqual([entry(first.id), entry(fifth.id)], terminal)
        revive()
        f.store.transact(f.session.id, 0, (s) => {
            s.heroDefeatProgress.version = 9
        })
        const future = structuredClone(f.state().heroDefeatProgress)
        hit(20)
        assert.equal(savedHero(victim).hp, 0, 'unknown optional statistics do not block accepted combat')
        assert.deepEqual(f.state().heroDefeatProgress, future)
        assert.deepEqual([entry(first.id), entry(fifth.id)], terminal)
    } finally {
        f.store.close()
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
