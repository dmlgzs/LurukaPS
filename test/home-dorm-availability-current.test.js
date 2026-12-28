import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer, heroData } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { dormPayload, dormTopics, homeMapId } from '../src/home-dorm.js'
import * as dormModule from '../src/home-dorm.js'
import { ErrorCode } from '../src/error-codes.js'
import { achievementFixture } from './achievement-fixture.js'

test('current 104001 is eligible for its configured dorm background and daily topic', (t) => {
    const f = achievementFixture('dorm-chiyo')
    t.after(() => f.store.close())
    const { tables, session, store } = f
    store.transact(session.id, 0, (s) => {
        grantRewards(tables, s, [{ itemtype: 1, itemid: 104001, itemnum: 1 }])
        s.tasks = []
        s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
        s.home.builds.push({
            guid: 922,
            build_id: 50011,
            build_type: 5,
            status: 1,
            locate: { block_id: 101, anchor: 7405623, direction: 0 },
        })
        s.home.inventory.push({ build_id: 50011, total_num: 1, used_num: 1, unlock: true })
    })
    f.call('EnterHome', { creator_id: session.id })
    const hero = f.state().player.heros_info.heros.find((h) => h.conf_id === 104001)
    const definition = tables.get('home_dorm_scene').find((r) => r.heroId === hero.conf_id)
    assert.equal(definition.canEnterDorm, 1)
    f.call('HomeDormCheckIn', { build_guid: 922, dorm_index: 1, hero_in: hero.guid, hero_out: '0' })
    f.call('HomeDormEnter', { build_guid: 922, hero_id: hero.guid })
    const state = structuredClone(f.state())
    assert.equal(state.home.dormVisit.hero_id, hero.guid)
    const background = dormPayload(tables, state).hero_back_ground.find((r) => r.hero_id === hero.guid)
    assert.equal(background.sceneid, definition.sceneId)
    const topic = dormTopics(tables, state, 1800000000).storys.find((s) => s.heor_id === hero.conf_id)
    assert(definition.dailyStory.split('|').some((x) => Number(x.split('#')[0]) === topic.story_id))
})

test('current dorm publication and new-entry eligibility use permanent available heroes while raw legacy assets survive', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    const now = 1800000000,
        account = 'dorm-current-availability'
    let session = {},
        seq = 1
    // Model only the old missing row, in this private provider. Never use
    // the retired case to hide a character present in the live catalogue.
    tables.cache.set(
        'hero',
        tables.get('hero').filter((row) => row.id !== 104001),
    )
    const game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0 })
    let oldGuid, validGuid, mainGuid
    const row = store.login(account, (id, open) => {
        const state = seedPlayer(tables, id, open)
        // Explicit historical ownership checkpoint, not a new normal-account grant.
        delete state.starterProfile
        delete state.normalStarterAvatar
        state.characterCustomized = true
        state.player.basic_info.lv = 30
        state.player.basic_info.lock_system = []
        state.tasks = []
        state.taskRecords = tables
            .get('task')
            .filter((t) => t.type === 1)
            .map((t) => ({ task_id: t.id, count: 1, time: 1 }))
        mainGuid = state.player.heros_info.heros.find((h) => h.type === 1).guid
        grantRewards(tables, state, [{ itemtype: 1, itemid: 101003, itemnum: 1 }])
        validGuid = state.player.heros_info.heros.find((h) => h.conf_id === 101003).guid
        const old = heroData(104001, id)
        oldGuid = old.guid
        state.player.heros_info.heros.push(old)
        return state
    })
    const state = () => store.load(row.id).state,
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(row.id),
        edit = (fn) => store.transact(row.id, 0, fn),
        call = (name, request = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            assert(e, name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
            })
        },
        decode = (packets, name) => {
            const e = protocol.byName.get(name),
                packet = packets.find((p) => p.id === e.id)
            assert(packet, name)
            return protocol.decode(e.rsp, packet.payload)
        }
    try {
        const packets = call('EnterGame', { open_id: account }),
            login = decode(packets, 'CSProtoEnterGame'),
            home = decode(packets, 'CSProtoHomeSync'),
            topics = decode(packets, 'SCProtoHomeHeroStoryInfoNtf'),
            summary = {
                publishedOldHero: login.data.heros_info.heros.some((h) => h.guid === oldGuid),
                backgroundOldHero: home.dorm.hero_back_ground.some((h) => h.hero_id === oldGuid),
                topicOldHero: topics.storys.some((s) => s.heor_id === 104001),
                newUnsupportedStyle: state().home.dorm.back_ground_scene.rewards.some((r) => r.itemid === 10400101),
                rawOldHeroRetained: state().player.heros_info.heros.some(
                    (h) => h.guid === oldGuid && h.conf_id === 104001,
                ),
            }
        assert.equal(summary.publishedOldHero, false)
        assert.equal(summary.backgroundOldHero, false)
        assert.equal(summary.topicOldHero, false)
        assert.equal(summary.newUnsupportedStyle, false)
        assert(summary.rawOldHeroRetained)
        assert(home.dorm.hero_back_ground.some((h) => h.hero_id === validGuid))
        assert.equal(
            dormModule.ownedDormHero(tables, state(), mainGuid).guid,
            mainGuid,
            'favor0 protagonist remains a real permanent actor; scene permission is a separate table rule',
        )
        const main = state().player.heros_info.heros.find((h) => h.guid === mainGuid),
            mainScene = tables.get('home_dorm_scene').find((r) => r.heroId === main.conf_id)
        assert.equal(
            home.dorm.hero_back_ground.some((h) => h.hero_id === mainGuid),
            mainScene?.canEnterDorm === 1,
        )
        assert(topics.storys.some((s) => s.heor_id === 101003))

        // A private saved placed-room and already-held legacy records checkpoint.
        edit((s) => {
            assert(!s.home.builds.some((b) => b.guid === 922))
            s.home.builds.push({
                guid: 922,
                build_id: 50011,
                build_type: 5,
                status: 1,
                locate: { block_id: 101, anchor: 7405623, direction: 0 },
            })
            s.home.inventory.push({ build_id: 50011, total_num: 1, used_num: 1, unlock: true })
            s.home.dorm.back_ground_scene.rewards.push({ itemtype: 40, itemid: 10400101, itemnum: 1 })
            s.home.dorm.hero_pajamas.push({ hero_id: oldGuid, pajamas_itemid: 10400101 })
            s.home.dorm.hero_back_ground.push({
                hero_id: oldGuid,
                sceneid: 32020,
                night_sceneid: 32021,
                itemid: 10400101,
            })
            s.home.dormTopics.heroes[104001] = { story_id: 601172, complete: false, legacyNote: 'retain-this-record' }
        })
        call('EnterHome')
        assert.equal(state().world.map_id, homeMapId(tables))
        call('HomeDormCheckIn', { build_guid: 922, dorm_index: 1, hero_in: validGuid, hero_out: '0' })
        call('HomeDormEnter', { build_guid: 922, hero_id: validGuid })
        assert.equal(state().home.dormVisit.hero_id, validGuid)
        const before = state(),
            stored = sql(),
            held = {
                oldActor: before.player.heros_info.heros.find((h) => h.guid === oldGuid),
                room: before.home.builds.find((b) => b.guid === 922),
                style: before.home.dorm.back_ground_scene,
                pajamas: before.home.dorm.hero_pajamas,
                background: before.home.dorm.hero_back_ground,
                visit: before.home.dormVisit,
                oldTopic: before.home.dormTopics.heroes[104001],
            }
        assert.throws(
            () => call('HomeDormCheckIn', { build_guid: 922, dorm_index: 2, hero_in: oldGuid, hero_out: '0' }),
            (e) => e.code === ErrorCode.HeroNotExist,
        )
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), stored)
        assert.throws(
            () => call('HomeHeroStoryReward', { storys: { heor_id: 104001, story_id: 601172 } }),
            (e) => e.code === ErrorCode.HeroNotExist,
        )
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), stored)
        const copy = structuredClone(before)
        const raw = structuredClone(held)
        const projected = dormPayload(tables, copy),
            topicProjection = dormTopics(tables, copy, now)
        assert(!projected.hero_back_ground.some((h) => h.hero_id === oldGuid))
        assert(!projected.hero_pajamas.some((h) => h.hero_id === oldGuid))
        assert(!topicProjection.storys.some((s) => s.heor_id === 104001))
        assert.deepEqual(
            {
                oldActor: copy.player.heros_info.heros.find((h) => h.guid === oldGuid),
                room: copy.home.builds.find((b) => b.guid === 922),
                style: copy.home.dorm.back_ground_scene,
                pajamas: copy.home.dorm.hero_pajamas,
                background: copy.home.dorm.hero_back_ground,
                visit: copy.home.dormVisit,
                oldTopic: copy.home.dormTopics.heroes[104001],
            },
            raw,
        )
        // currentHeroAvailable intentionally accepts abyss snapshots; dorms may not.
        const abyss = heroData(107002, row.id)
        abyss.abyss = true
        copy.player.heros_info.heros.push(abyss)
        assert(!dormPayload(tables, copy).hero_back_ground.some((h) => h.hero_id === abyss.guid))
        assert(!dormTopics(tables, copy, now).storys.some((s) => s.heor_id === 107002))
    } finally {
        store.close()
    }
})
