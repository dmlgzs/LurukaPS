import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { worldEnemyRespawnSource } from '../src/world-enemy-respawn-state.js'
import { enemyDefinition } from '../src/enemy-state.js'

function fixture(name) {
    const f = achievementFixture(name)
    let now = 1800000000
    f.game.clock = () => now
    f.game.rng = () => 0
    f.store.transact(f.session.id, now, (s) => {
        qualifyCurrentCombatWorld(f.tables, s)
        fundCurrentCombatActors(f.tables, s)
    })
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.call('MapLoadFinish')
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    return {
        ...f,
        decode,
        at: (value) => {
            now = value
        },
        now: () => now,
    }
}
function assertRefresh(f, frames, id, members = []) {
    const at = frames.findIndex((p) => p.id === 9103 && f.decode(p).map_info?.objs.some((r) => r.obj_id === id)),
        refresh = at >= 0 ? f.decode(frames[at]) : null
    assert(refresh, 'nonempty world-object refresh is required')
    assert.equal(refresh.cmd, 38, 'native0602896c must run the refresh cache invalidation, not interaction2')
    assert(
        !refresh.map_info.default_objs?.length,
        'do not temporarily reconstruct a random group without its declaration',
    )
    // Native0602896c clears the nonbattle cache at cmd38. Only later HP can
    // initialize the new actor; a pre-refresh alive packet would be discarded.
    const later = frames
        .slice(at + 1)
        .filter((p) => p.id === 10009)
        .flatMap((p) => f.decode(p).infos)
    for (const uuid of members) {
        const row = later.find((r) => r.uuid === uuid)
        assert(row?.hp > 0, 'new-life HP follows the cache-clearing refresh')
        assert.equal(row.alive_state, 0)
        assert.equal(row.final_blow_guid, '0')
    }
    return refresh
}

test('real ordinary-world retirement and table-timed rebirth use refresh38 before new-life HP with codec rollback', () => {
    const f = fixture('world-refresh-timed-current')
    try {
        const source = f.tables
            .get('worldmap_100')
            .filter((r) => f.tables.find('world_spawner', r.spawnerId)?.objectType === 50)
            .map((r) => worldEnemyRespawnSource(f.tables, f.state(), 100, r.id))
            .find(
                (s) =>
                    s &&
                    s.members.every((id) => {
                        const d = enemyDefinition(f.tables, f.state(), id)
                        return d?.max_hp > 1 && !d.hp_phases
                    }),
            )
        assert(source)
        const manager = f.state().player.group_mgrs.find((m) => m.type === 1),
            hero = manager.groups.find((g) => g.id === manager.cur_group).control,
            position = new WorldObjectCatalog(f.tables).object(100, source.row.id).pos
        f.call('StateUpdate', { move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: position, angle: 0 } }] } })
        f.call('TryCreateWorldObj', { objs: source.members })
        f.at(f.now() + 1)
        f.call('BattleInfoReduce', {
            base_time: String(f.now() * 1000),
            uint64_dic: [hero, ...source.members],
            battle_info: source.members.map((id, i) => ({
                hurt_info: {
                    from_id: '1',
                    tar_id: String(i + 2),
                    hp_change: -enemyDefinition(f.tables, f.state(), id).max_hp,
                    dmg_inc_id: i + 1,
                    verify_info: { op_time: '0' },
                },
            })),
        })
        const saved = f.state(),
            key = '100:' + source.row.id,
            timer = saved.worldEnemyRespawns.entries[key]
        assert.equal(timer.due, f.now() + source.rule.seconds)
        assert(source.members.every((id) => saved.combat.entities[id].hp === 0))
        f.at(timer.due)
        const before = structuredClone(f.state()),
            pending = structuredClone([...f.store.pending]),
            sql = () => f.store.db.prepare('SELECT revision,state FROM players').get(),
            oldSql = sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, value, ...args) {
                if (
                    type === f.protocol.byId.get(9103).rsp &&
                    value.cmd === 38 &&
                    value.map_info?.objs?.some((r) => r.obj_id === source.row.id)
                )
                    throw Error('world-refresh-codec')
                return encode.call(this, type, value, ...args)
            }
            assert.throws(() => f.game.tick(f.session.id, f.session), /world-refresh-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual([...f.store.pending], pending)
            assert.deepEqual(sql(), oldSql)
        } finally {
            f.protocol.encode = encode
        }
        const frames = f.game.tick(f.session.id, f.session)
        assertRefresh(f, frames, source.row.id, source.members)
        assert.equal(f.state().worldEnemyRespawns.entries[key], undefined)
        assert.deepEqual(f.state().player.sbag_infos, saved.player.sbag_infos, 'rebirth does not award another kill')
    } finally {
        f.store.close()
    }
})

test('actual day-night habitat replacement refreshes only changed lives and publishes new HP after native invalidation', () => {
    const f = fixture('world-refresh-habitat-current')
    try {
        const timed = Object.values(f.state().worldObjects).find((r) => {
            const groups = r.expand_data?.random_battle_group?.random_groups
            return r.claims?.random_habitat && groups?.length === 1 && groups[0].type === 1 && groups[0].group_id
        })
        assert(timed, 'current table has an unlocked daytime habitat')
        const key = '100:' + timed.obj_id,
            generation = timed.claims.random_habitat.generation
        assertRefresh(f, f.call('DayWeatherSync', { weather: 16 }), timed.obj_id)
        assert(f.state().worldObjects[key].claims.random_habitat.generation > generation)
        const frames = f.call('DayWeatherSync', { weather: 1 }),
            root = ((3n << 56n) | BigInt(timed.obj_id)).toString(),
            activation = f.state().combat.enemyActivations[root],
            members = activation.packIds.map((_, i) => (BigInt(root) | (BigInt(i) << 32n)).toString())
        assertRefresh(f, frames, timed.obj_id, members)
        assert(
            !f
                .call('DayWeatherSync', { weather: 1 })
                .some((p) => p.id === 9103 && f.decode(p).map_info?.objs?.some((r) => r.obj_id === timed.obj_id)),
            'unchanged habitat data must not force another new life',
        )
    } finally {
        f.store.close()
    }
})
