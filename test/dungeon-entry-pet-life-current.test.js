import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { combatState } from '../src/combat-state.js'

function seedLife(state, guid) {
    const battle = combatState(state, 1800000000)
    battle.friendlyPets = {
        [guid]: { version: 1, uuid: guid, hp: 192, max_hp: 1500, alive_state: 0, duration: 30, remaining: 0 },
    }
    battle.petSp = { [guid]: 37 }
    battle.entities['999'] = { uuid: '999', sp: 79 }
}

function checkEntry(f, packets, guid) {
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const cut = packets.findIndex((p) => p.id === 9103 && decode(p).cmd === 256)
    assert(cut > 0)
    for (const phase of [packets.slice(0, cut), packets.slice(cut + 1)]) {
        const pet = phase
            .filter((p) => p.id === 10009)
            .flatMap((p) => decode(p).infos)
            .find((r) => r.uuid === guid)
        assert.deepEqual([pet?.hp, pet?.sp, pet?.alive_state], [192, 37, 0])
    }
    const combat = f.state().combat
    assert.equal(combat.friendlyPets[guid].hp, 192)
    assert.equal(combat.petSp[guid], 37)
    assert.equal(combat.entities['999'], undefined)
}

function regularStory(t) {
    const f = petModelFixture('story-entry-pet-life')
    t.after(() => f.store.close())
    const pet = f.owned(500001)
    const hero = f.state().player.heros_info.heros[0].guid
    f.call('WearPet', { hero_guid: hero, pet_guid: pet.guid })
    const graph = new TaskGraphs(f.tables).get(404002)
    f.store.transact(f.session.id, 0, (s) => {
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10045)))
        s.tasks = [
            {
                task_id: 404002,
                nodes: [makeNode(graph, 5, s)],
                finish_nodes: [],
                reward_nodes: [],
                client_trace: true,
                start_time: 1800000000,
            },
        ]
        ;(s.taskEpochs ??= {})[404002] = 1
        seedLife(s, pet.guid)
    })
    const packets = f.call('CampaignCreate', { group_id: 905, difficulty: 1 })
    assert.equal(f.state().world.map_id, 101002)
    return { f, pet, hero, packets }
}

test('9500 preserves the permanent pet during a regular story admission without restoring the old encounter', (t) => {
    const { f, pet, packets } = regularStory(t)
    checkEntry(f, packets, pet.guid)
    f.call('CampaignQuit')
    assert.equal(f.state().combat.friendlyPets[pet.guid].hp, 192)
    assert.equal(f.state().combat.petSp[pet.guid], 37)
})

test('9501 carries the failed attempt pet vitals through story and solo commission restarts exactly once', (t) => {
    const { f, pet, hero } = regularStory(t)
    const failAndRestart = (id, sp) => {
        f.call('StartDungeonClientOk')
        f.store.transact(f.session.id, 0, (s) => {
            seedLife(s, pet.guid)
            s.combat.petSp[pet.guid] = sp
            s.combat.friendlyPets[pet.guid].hp = 140
        })
        f.call('BattleInfoReduce', {
            base_time: String(1800000000000 + id),
            uint64_dic: [hero],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '1', hp_change: -0x7fffffff, dmg_inc_id: id } }],
        })
        f.call('EndDungeonScene', { result: 4 })
        const frames = f.call('CampaignRestart')
        const rows = frames
            .filter((p) => p.id === 10009)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(10009).rsp, p.payload).infos)
        const partner = rows.find((r) => r.uuid === pet.guid)
        assert.deepEqual([partner?.hp, partner?.sp], [140, sp])
        assert(rows.some((r) => r.uuid === hero && r.hp > 0))
        assert.equal(f.state().combat.entities['999'], undefined)
        const before = structuredClone(f.state())
        assert(!f.call('CampaignRestart').some((p) => p.id === 9103))
        assert.deepEqual(f.state(), before)
    }
    failAndRestart(21, 37)
    f.call('CampaignQuit')
    f.call('EnterEntrust', { entrust_id: 1 })
    failAndRestart(25, 0)
})

test('9503 restores a suspended permanent partner and cooldowns after the forced 5987 trial', (t) => {
    const f = petModelFixture('story-forced-return-pet-life')
    t.after(() => f.store.close())
    const pet = f.owned(500001)
    const hero = f.state().player.heros_info.heros[0].guid
    f.call('WearPet', { hero_guid: hero, pet_guid: pet.guid })
    const graph = new TaskGraphs(f.tables).get(900001)
    const skill = pet.inherent_skills.find((row) => row.skill_slot === 206).skill_id
    f.store.transact(f.session.id, 0, (s) => {
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10045)))
        s.tasks = [
            {
                task_id: 900001,
                nodes: [makeNode(graph, 3, s)],
                finish_nodes: [],
                reward_nodes: [],
                client_trace: true,
                start_time: 1800000000,
            },
        ]
        ;(s.taskEpochs ??= {})[900001] = 1
        seedLife(s, pet.guid)
        s.player.heros_info.battle_infos.find((row) => row.hero_id === hero).sp = 51
        s.combat.heroCooldowns = {
            version: 1,
            actors: {
                [pet.guid]: {
                    [skill]: { skill_id: skill, begin_time: '1799999998000', cd_time_p: '1800000016000', cd: 18000 },
                },
            },
        }
    })
    const entry = f.call('CampaignCreate', { group_id: 230, difficulty: 1 })
    const vitals = entry
        .filter((p) => p.id === 10009)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).infos)
    assert.deepEqual(
        vitals.filter((row) => row.uuid === hero).map((row) => row.sp),
        [51, 0],
    )
    assert.deepEqual(
        vitals.filter((row) => row.uuid === pet.guid).map((row) => [row.hp, row.sp]),
        [
            [192, 37],
            [192, 0],
        ],
    )
    assert.equal(f.state().player.heros_info.battle_infos.find((row) => row.hero_id === hero).sp, 51)
    assert.equal(f.state().combat.petSp[pet.guid], 37)
    assert.equal(f.state().combat.heroCooldowns, undefined)
    f.call('TrialGroupChange', { open: true, trial_id: 6242 })
    const trial = f.state().trialGroup.heroes[0].guid
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const quit = () => f.call('CampaignQuit')
    const before = structuredClone(f.state())
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, v, ...args) {
            if (type === this.byId.get(9103).rsp && v.cmd === 256) throw Error('return-cut-rollback')
            return encode.call(this, type, v, ...args)
        }
        assert.throws(quit, /return-cut-rollback/)
        assert.deepEqual(f.state(), before)
    } finally {
        f.protocol.encode = encode
    }
    const frames = quit()
    const left = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 6)
    const ack = frames.findIndex((p) => p.id === 9503)
    const cut = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 256)
    assert(left >= 0 && left < ack && ack < cut)
    for (const part of [frames.slice(left + 1, ack), frames.slice(ack + 1, cut)]) {
        const rows = part.filter((p) => p.id === 10009).flatMap((p) => decode(p).infos)
        const restored = rows.find((row) => row.uuid === pet.guid)
        assert.deepEqual([restored?.hp, restored?.sp], [192, 37])
        assert.equal(rows.find((row) => row.uuid === hero)?.sp, 51)
        assert(!rows.some((row) => row.uuid === trial))
    }
    const saved = f.state()
    assert.equal(saved.trialGroup, undefined)
    assert.equal(saved.combat.friendlyPets[pet.guid].hp, 192)
    assert.equal(saved.combat.petSp[pet.guid], 37)
    assert.equal(saved.combat.heroCooldowns.actors[pet.guid][skill].cd_time_p, '1800000016000')
    assert.equal(saved.combat.entities['999'], undefined)
    assert.equal(saved.storyCampaign, undefined)
    f.call('TrialGroupChange', { open: false })
    assert.equal(f.state().combat.petSp[pet.guid], 37)
})

test('9510 carries the actual bound pet through a material entry and preserves explicit zero SP over a stale entity', (t) => {
    const f = materialServerFixture('material-entry-pet-life')
    t.after(() => f.close())
    f.call('GMCommand', { command: Buffer.from('give 5 500001 1').toString('base64') })
    const state = f.state(),
        hero = state.player.heros_info.heros.find((h) => h.type === 1),
        pet = state.pets.find((p) => p.config_id === 500001)
    f.call('WearPet', { hero_guid: hero.guid, pet_guid: pet.guid })
    f.store.transact(state.player.basic_info.id, 0, (s) => {
        seedLife(s, pet.guid)
        s.combat.entities[pet.guid] = { uuid: pet.guid, sp: 92 }
        s.combat.petSp[pet.guid] = 0
    })
    const packets = f.begin(30101)
    const infos = packets
        .filter((p) => p.id === 10009)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).infos)
    const values = infos.filter((x) => x.uuid === pet.guid).map((x) => [x.hp, x.sp])
    assert.deepEqual(values, [
        [192, 0],
        [192, 0],
    ])
    assert.equal(f.state().combat.petSp[pet.guid], 0)
    assert.equal(f.state().combat.entities['999'], undefined)
})
