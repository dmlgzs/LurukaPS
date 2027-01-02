import test from 'node:test'
import assert from 'node:assert/strict'
import { abyssFixture } from './abyss-fixture.js'
import { abyssRoute } from '../src/abyss-catalog.js'
import { configTime } from '../src/shops.js'
import { heroData } from '../src/player.js'
import { ErrorCode } from '../src/error-codes.js'
import policy from '../configs/abyss-policy.json' with { type: 'json' }
import routes from '../configs/abyss-routes.json' with { type: 'json' }

const ids = (text) => String(text).split('|').map(Number)
const numbered = new Set(routes.routes.filter((row) => row.policy === 'numbered_scene').map((row) => row.dungeon_id))

function withScenes(value, run) {
    const before = policy.numberedScenes
    policy.numberedScenes = value
    try {
        return run()
    } finally {
        policy.numberedScenes = before
    }
}
function seasonFixture(name, season) {
    const f = abyssFixture(name)
    f.time.now = configTime(season.startTime) + 3600
    f.store.transact(f.session.id, 0, (s) => {
        // The seasons open after the two permanent modes.
        const passed = (mode) => ({
            levels: Object.fromEntries(
                ids(f.tables.find('abbys_mode', mode).level).map((id) => [id, { passed: true, star_num: 3 }]),
            ),
        })
        s.abyss = { modes: { 1: passed(1), 2: passed(2) } }
        for (const id of [101003, 101010])
            if (!s.player.heros_info.heros.some((hero) => hero.conf_id === id))
                s.player.heros_info.heros.push(heroData(id, f.session.id))
    })
    return f
}
function challenge(f, level) {
    const request = f.request(3, level.id)
    request.challenge_list.forEach((node, part) => {
        node.buff_id = ids(f.tables.find('abbys_buff_group', ids(level.buffGroupid)[part]).buffList)[0]
    })
    return f.call('AbyssChallenge', request)
}
function clearRoom(f) {
    f.call('MultiCampaignPlayerLoaded')
    f.call('StartDungeonClientOk')
    f.call('AbyssChallengeRealStart')
    f.time.now += 30
    for (let wave = 0; wave < 8 && f.state().abyssRun.phase !== 'won'; wave++) {
        const { combat, abyssRun: run } = f.state()
        if (run.phase === 'intro') {
            f.call('AbyssBossIntroDone', { stage_id: run.intro.stage_id })
            continue
        }
        const enemies = Object.values(combat.entities).filter(
            (row) => run.wave_objects.includes(row.object_id) && row.hp > 0,
        )
        assert(enemies.length > 0, `room ${run.dungeon_id} has no enemies left to defeat`)
        f.call('BattleInfoReduce', {
            base_time: String(++f.time.now * 1000),
            uint64_dic: [run.challenges[run.part_index].control, ...enemies.map((row) => row.uuid)],
            battle_info: enemies.map((row, i) => ({
                hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -row.hp },
            })),
        })
    }
    assert.equal(f.state().abyssRun.phase, 'won')
}

test('every room of every season in the loaded tables can be cleared in order', () => {
    const probe = abyssFixture('abyss-season-list'),
        seasons = probe.tables.get('abbys_time')
    probe.store.close()
    assert(seasons.length > 0)
    withScenes('enabled', () => {
        for (const season of seasons) {
            const f = seasonFixture('abyss-season-' + season.id, season)
            try {
                for (const id of ids(season.level)) {
                    const level = f.tables.find('abbys_level', id),
                        rooms = ids(level.dungeonId)
                    challenge(f, level)
                    rooms.forEach((room, part) => {
                        const run = f.state().abyssRun
                        assert.equal(run.dungeon_id, room)
                        assert.equal(run.part_index, part)
                        clearRoom(f)
                        if (part + 1 < rooms.length) f.call('AbyssChallengeNext')
                    })
                    assert.equal(f.state().abyss.rotation.id, season.id)
                    assert.equal(f.state().abyss.rotation.levels[id].passed, true)
                    f.call('AbyssChallengeQuit')
                }
            } finally {
                f.store.close()
            }
        }
    })
})

test('a room with several unlike scenes stays closed until its scene rule is enabled', (t) => {
    const probe = abyssFixture('abyss-season-closed-list'),
        season = probe.tables
            .get('abbys_time')
            .find((row) =>
                ids(probe.tables.find('abbys_level', ids(row.level)[0]).dungeonId).some((id) => numbered.has(id)),
            )
    probe.store.close()
    if (!season) return t.skip('The loaded tables have no such room')
    const f = seasonFixture('abyss-season-closed', season)
    try {
        const level = f.tables.find('abbys_level', ids(season.level)[0]),
            room = ids(level.dungeonId).find((id) => numbered.has(id)),
            before = f.state()
        withScenes('closed', () => {
            assert.throws(() => abyssRoute(f.tables, room), { code: ErrorCode.FunctionClosed })
            assert.throws(() => challenge(f, level), { code: ErrorCode.FunctionClosed })
        })
        assert.equal(f.state().abyssRun, undefined)
        assert.deepEqual(f.state().player.group_mgrs, before.player.group_mgrs)
        withScenes('enabled', () => challenge(f, level))
        assert.equal(f.state().abyssRun.level_id, level.id)
    } finally {
        f.store.close()
    }
})
