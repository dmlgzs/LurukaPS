import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { achievementCatalogue } from '../src/achievements.js'
import { bossRageRule, bossRageValue } from '../src/boss-rage-progress.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { createHash } from 'node:crypto'
import { enemyHpPhases, enemyHpView } from '../src/enemy-hp-phases.js'

test('rage histogram preserves exact thresholds and treats malformed committed data as unknown', () => {
    const tables = new Tables(configuration().tables),
        state = {
            player: { basic_info: { id: 1 } },
            bossRageProgress: {
                version: 1,
                ownerId: 1,
                buckets: { 10: '1', 11: '2' },
                revision: 3,
                noticeRevision: 1,
            },
        }
    assert.equal(bossRageValue(tables, state, [16026, 10, 2]), 1)
    assert.equal(bossRageValue(tables, state, [16026, 11, 3]), 3)
    assert.equal(bossRageRule(tables, [16026, 0, 1]), false)
    assert.equal(bossRageRule(tables, [16026, 101, 1]), false)
    state.bossRageProgress = null
    assert.equal(bossRageValue(tables, state, [16026, 10, 1]), null)
    assert.strictEqual(state.bossRageProgress, null)
    state.bossRageProgress = {
        version: 1,
        ownerId: 1,
        buckets: { 10: '18446744073709551616' },
        revision: 1,
        noticeRevision: 0,
    }
    assert.equal(bossRageValue(tables, state, [16026, 10, 1]), null)
})

function fixture() {
    const previous = process.env.LURUKAPS_TEST_LAYOUT
    process.env.LURUKAPS_TEST_LAYOUT = '5'
    try {
        return petModelFixture('boss-rage-current')
    } finally {
        if (previous === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = previous
    }
}
test('native Buff rage entry uses exact aggregate HP, ignores other tag families and repeated active buffs, and rolls back its milestone', () => {
    const f = fixture(),
        state = () => f.state(),
        saved = () => committedPlayer(f.store, f.session.id),
        encode = f.protocol.encode,
        goal = 5030049,
        objectId = 200585,
        boss = ((3n << 56n) | BigInt(objectId)).toString(),
        value = (percent = 10) => bossRageValue(f.tables, state(), [16026, percent, 1])
    let ms = 1800000000000,
        index = 0
    f.game.clock = () => Math.floor(ms / 1000)
    f.game.arenaClockMs = () => ms
    try {
        assert.equal(f.store.layoutVersion, 5)
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        assert.equal(value(), 0)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [107002] })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: hero.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = hero.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            row = f.tables.find('worldmap_100', objectId),
            xyz = row.position.split('|').map((n) => Math.round(Number(n) * 100))
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero.guid, info: { pos: { x: xyz[0], y: xyz[1], z: xyz[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [boss] })
        const hp = (n) =>
                f.store.transact(f.session.id, ms / 1000, (s) => {
                    const definition = enemyDefinition(f.tables, s, boss)
                    assert.equal(f.tables.find('enemy', definition.config_id).enemyType, 1)
                    s.combat.entities[boss] = {
                        ...s.combat.entities[boss],
                        ...definition,
                        uuid: boss,
                        hp: n,
                        max_hp: 100,
                        ...(definition.hp_phases
                            ? { hp_phases: enemyHpPhases(100, definition.hp_phases.join('|')) }
                            : {}),
                        alive_state: 0,
                    }
                }),
            uid = () => ((BigInt(f.session.id) << 32n) | (1000n << 16n) | BigInt(++index)).toString(),
            frame = (target, id, config = 600030, op = 1, layer = 1) => ({
                base_time: String(ms),
                uint64_dic: [target, id, String(config)],
                battle_info: [
                    {
                        element_info: {
                            tar_id: '1',
                            uniqueId: '2',
                            op,
                            buff: {
                                cfg_id: 3,
                                layer,
                                begin_time: '0',
                                attacker_id: '1',
                                executor_id: '1',
                                source_id: '1',
                                creator_id: '1',
                                from_type: 1,
                                from_params: 0,
                            },
                            verify_info: { source_type: 1, op_time: '0' },
                        },
                    },
                ],
            }),
            call = (request) => f.call('BattleInfoReduce', request),
            remove = (id, config = 600030) => call(frame(boss, id, config, 2))
        hp(11)
        const first = uid(),
            second = uid()
        call(frame(boss, first))
        assert.equal(value(), 0, '11 percent is not at most10 percent')
        assert.equal(value(11), 1, 'the histogram does not hardcode the existing ten-percent goal')
        hp(7)
        call(frame(boss, second, 400011218))
        assert.equal(value(), 0, 'another Rage buff while already raging is not an entry')
        remove(first)
        remove(second, 400011218)
        hp(10)
        const phaseView = enemyHpView(state().combat.entities[boss], 10)
        assert(phaseView.hp * 100 > phaseView.max_hp * 10, 'the current bar is above10% while aggregate HP is10%')
        call(frame(hero.guid, uid()))
        assert.equal(value(), 0, 'a hero with the same native flag is not a boss')
        call(frame(boss, uid(), 400075520))
        assert.equal(value(), 0, 'an ImmuneElement tagged203 does not increment the native rage counter')
        call(frame(boss, uid(), 600030, 7))
        assert.equal(value(), 0, 'temporary incoming Combine data does not execute a Buff')
        const id = uid(),
            request = frame(boss, id, 600030, 1, 0),
            before = structuredClone(state()),
            disk = saved(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === schema && data.achievements.some((row) => row.id === goal && row.count[0] === 1)) {
                intercepted = true
                throw Error('boss-rage-codec')
            }
            return encode.call(this, type, data, ...args)
        }
        assert.throws(() => call(request), /boss-rage-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        const unchanged = () => {
            assert.deepEqual(state(), before)
            assert.deepEqual(saved(), disk)
            assert.strictEqual(f.store.pending.get(f.session.id), pending)
        }
        unchanged()
        f.store.db.exec(
            "CREATE TRIGGER fail_boss_rage BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'boss-rage-sql'); END",
        )
        try {
            assert.throws(() => call(request), /boss-rage-sql/)
        } finally {
            f.store.db.exec('DROP TRIGGER fail_boss_rage')
        }
        unchanged()
        const packets = call(request)
        assert.equal(value(), 1, 'exactly10 percent and a zero-layer live Buff use the native flag semantics')
        assert.equal(state().bossRageProgress.buckets[10], '1')
        assert(
            state().combat.bossRageReceipts[id].startsWith(
                createHash('sha256').update(f.session.token).digest('hex') + ':',
            ),
        )
        assert.equal(saved().persisted.bossRageProgress.buckets[10], '1')
        assert(
            packets.some(
                (p) =>
                    p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((row) => row.id === goal),
            ),
        )
        call(request)
        call(frame(boss, uid(), 600030))
        assert.equal(value(), 1)
        // Remove every real Rage receiver; the other family and Combine input
        // deliberately remain and must not suppress a later actual entry.
        const active = Object.values(state().combat.elements).filter(
            (r) => r.tar_id === boss && r.op !== 7 && r.buff?.cfg_id === 600030,
        )
        for (const row of active) remove(row.uniqueId)
        ms += 10
        call(frame(boss, id))
        assert.equal(value(), 1, 'reusing an old native UID is still a replay after deletion')
        remove(id)
        const remote = uid()
        call(frame(boss, remote, 600030, 10))
        assert.equal(value(), 2, 'a new RemoteExecute Buff follows the same native counter contract')
        f.call('AchievementReward', { u32: goal })
        remove(remote)
        const nextSession = {}
        f.call('Login', { open_id: f.name }, nextSession)
        f.store.setOnline(nextSession.id, true, nextSession.token)
        f.call('EnterGame', { open_id: f.name }, nextSession)
        f.call('MapLoadFinish', {}, nextSession)
        assert.equal(value(), 2)
        assert(state().achievements.entries[goal].claimed)
        assert.notEqual(nextSession.token, f.session.token)
        hp(10)
        ms += 10
        f.call('BattleInfoReduce', frame(boss, id), nextSession)
        assert.equal(value(), 3, 'an admitted new connection can reuse a retired native UID for a new entry')
        assert(
            state().combat.bossRageReceipts[id].startsWith(
                createHash('sha256').update(nextSession.token).digest('hex') + ':',
            ),
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
