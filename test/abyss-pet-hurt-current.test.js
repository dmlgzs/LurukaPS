import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { configTime } from '../src/shops.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { heroBattleLimits } from '../src/battle.js'

test('current abyss pet hurts acknowledge predicted damage and apply each damage index once', () => {
    const f = petModelFixture('abyss-pet-hurt-current'),
        season = f.tables.get('abbys_time')[0],
        now = configTime(season.startTime) + 60,
        level = f.tables.find('abbys_level', 101001),
        encode = f.protocol.encode
    f.game.clock = () => now
    try {
        for (const id of [101010, 107002]) f.call('GMCommand', modelCommand('give', [1, id, 1]))
        const pet = f.owned(500001)
        f.store.transact(f.session.id, 0, (s) => {
            // Independent post-tutorial entry qualification, not fabricated
            // combat, death or victory history.
            s.tasks = []
            s.taskRecords = [{ task_id: 107016, count: 1 }]
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
            s.abyss = {
                modes: { 1: { levels: { 10007: { passed: true } } }, 2: { levels: { 20007: { passed: true } } } },
            }
            const predecessor = Number(level.condition.split('#')[1])
            if (predecessor) s.abyss.rotation = { id: season.id, levels: { [predecessor]: { passed: true } } }
            new SystemUnlocks(f.tables).prepare(s)
        })
        const heroes = [101010, 107002].map((id) => f.state().player.heros_info.heros.find((h) => h.conf_id === id))
        const entry = f.call('AbyssChallenge', {
            mode: level.mode,
            abyss_level: level.id,
            challenge_list: level.dungeonId.split('|').map((id, index) => ({
                dungeon_id: Number(id),
                buff_id: Number(
                    f.tables
                        .find('abbys_buff_group', Number(level.buffGroupid.split('|')[index]))
                        .buffList.split('|')[0],
                ),
                control: heroes[index].guid,
                heros: [0, 1, 2].map((slot) => ({
                    index: slot,
                    hero: {
                        hero_guid: slot === 0 ? heroes[index].guid : '0',
                        pet_guid: slot === 0 && index === 0 ? pet.guid : '0',
                    },
                })),
            })),
        })
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        f.call('AbyssChallengeRealStart')
        if (f.state().abyssRun.phase === 'intro')
            f.call('AbyssBossIntroDone', { stage_id: f.state().abyssRun.intro.stage_id })
        const run = f.state().abyssRun,
            target = run.pets[0].guid,
            maxHp = heroBattleLimits(run.petAttrs[target]).hp,
            enemy = Object.values(f.state().combat.entities).find(
                (e) => run.wave_objects.includes(e.object_id) && e.hp > 0,
            ),
            ntf = f.protocol.byName.get('SCProtoBattleInfoReduceNtf'),
            life = f.protocol.byName.get('CSProtoObjBattleInfoSync'),
            hit = (index, delta = -7) =>
                f.call('BattleInfoReduce', {
                    base_time: String(now * 1000 + 1),
                    uint64_dic: [enemy.uuid, target],
                    battle_info: [
                        { hurt_info: { from_id: '1', tar_id: '2', hp_change: delta, cur_hp: 0, dmg_inc_id: index } },
                    ],
                }),
            acknowledged = (packets, index, hp) => {
                const packet = packets.find((p) => p.id === ntf.id)
                assert(packet, 'The pet needs10706 to remove its predicted DamageIndex')
                const value = f.protocol.decode(ntf.rsp, packet.payload)
                assert.deepEqual(value.uint64_dic, [enemy.uuid, target])
                assert.equal(value.battle_info[0].hurt_info.dmg_inc_id, index)
                assert.equal(value.battle_info[0].hurt_info.cur_hp, hp)
            }
        const snapshot = (frames) =>
            frames
                .filter((p) => p.id === life.id)
                .flatMap((p) => f.protocol.decode(life.rsp, p.payload).infos)
                .find((r) => r.uuid === target)
        const checkLife = (frames, hp) => {
            const value = snapshot(frames)
            assert(value)
            assert.equal(value.hp, hp)
            assert.equal(value.alive_state, hp > 0 ? 0 : 1)
        }
        const attributes = (frames) =>
            frames
                .filter((p) => p.id === 10006)
                .flatMap((p) =>
                    f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).heros.map((h) => h.hero_guid),
                )
        assert.equal(run.challenges.length, 2)
        assert.deepEqual(attributes(entry).sort(), [...run.heroes, ...run.pets].map((actor) => actor.guid).sort())
        checkLife(entry, maxHp)
        assert.equal(run.phase, 'running')
        assert(maxHp > 30)
        assert.equal(f.state().petDefeatProgress, undefined)
        const first = hit(1)
        assert.equal(f.state().abyssRun.pet_hp[target], maxHp - 7)
        acknowledged(first, 1, maxHp - 7)
        const synced = first.find((p) => p.id === life.id)
        assert(synced)
        assert.equal(f.protocol.decode(life.rsp, synced.payload).infos.find((i) => i.uuid === target).hp, maxHp - 7)
        assert(first.indexOf(synced) < first.findIndex((p) => p.id === ntf.id))
        acknowledged(hit(1), 1, maxHp - 7)
        assert.equal(f.state().abyssRun.pet_hp[target], maxHp - 7, 'Retry must not subtract pet HP again')
        hit(3)
        hit(2)
        assert.equal(f.state().abyssRun.pet_hp[target], maxHp - 21, 'First-seen out-of-order indices still count')
        checkLife(f.call('EnterWorldMap', { map_id: run.map_id, point_id: 0 }), maxHp - 21)
        const before = structuredClone(f.state()),
            sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            sequences = () => f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            beforeSql = sql(),
            beforeSequences = sequences(),
            responseType = ntf.rsp
        let intercepted = false
        f.protocol.encode = function (type, ...args) {
            if (type === responseType) {
                intercepted = true
                throw Error('abyss-pet-hurt-codec')
            }
            return encode.call(this, type, ...args)
        }
        assert.throws(() => hit(4), /abyss-pet-hurt-codec/)
        assert(intercepted)
        assert.deepEqual(f.state(), before, 'Failed encoding must restore HP and the damage receipt')
        assert.deepEqual(sql(), beforeSql)
        assert.deepEqual(sequences(), beforeSequences)
        f.protocol.encode = encode
        acknowledged(hit(4), 4, maxHp - 28)
        acknowledged(hit(5, -maxHp), 5, 0)
        assert.equal(f.state().abyssRun.pet_hp[target], 0)
        assert.equal(f.state().petDefeatProgress.count, '1')
        assert.equal(f.state().petDefeatProgress.last.lifecycle, 'abyss-formation')
        acknowledged(hit(5, -maxHp), 5, 0)
        assert.equal(f.state().abyssRun.pet_hp[target], 0)
        assert.equal(f.state().petDefeatProgress.count, '1')
        assert.deepEqual(f.state().abyssRun.dead_hero_ids, [], 'Pet defeat is not a hero fall')
        assert.equal(f.state().pets.find((p) => p.guid === pet.guid).guid, pet.guid)
        const reconnected = f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(f.state().world.map_id, run.map_id)
        assert.equal(f.state().abyssRun.instance_id, run.instance_id)
        checkLife(reconnected, 0)
        const loginActors = attributes(reconnected)
        assert(
            loginActors.includes(pet.guid) && loginActors.includes(target),
            'login still sends both the permanent roster and its copies',
        )
        assert.equal(f.state().petDefeatProgress.count, '1')
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
