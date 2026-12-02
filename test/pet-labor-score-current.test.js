import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'
import { petLaborScoreValue } from '../src/pet-labor-score-progress.js'
import { permanentPetGuid } from '../src/pet-guid.js'

test('current owned pet acquisition completes the work-score achievement from current labor grade with atomic sync and durable completion', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        name = 'pet-labor-score-current'
    let seq = 1
    const call = (name, request = {}, target = session) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(target, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
        })
    }
    const state = () => store.load(session.id).state,
        disk = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload),
        grant = () =>
            call('GMCommand', {
                command: Buffer.from('give').toString('base64'),
                args: ['5', '500214', '1'].map((s) => Buffer.from(s).toString('base64')),
            }),
        raw = (s, tokens = [15026, 1, 40, 1], facts) => petLaborScoreValue(tables, s, tokens, facts)
    try {
        call('EnterGame', { open_id: name })
        assert.equal(tables.find('achievement', 2060003).finishCondition, '15026#1#40#1')
        assert.equal(tables.find('pet_home_talent', 500214).laborScoreLimit, '50#70')
        const current = tables.get('achievement').filter((row) => row.finishCondition.startsWith('15026#'))
        assert.equal(current.length, 18)
        assert(current.every((row) => achievementCatalogue(tables).rules.get(row.id).supported))
        assert.equal(raw(state()), 0)
        const before = state(),
            beforeSQL = disk(),
            encode = protocol.encode,
            type = protocol.byName.get('CSProtoAchievementSync').rsp
        protocol.encode = function (name, ...args) {
            if (name === type) throw Error('labor-score-achievement-encode')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(grant, /labor-score-achievement-encode/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), beforeSQL)
        const out = grant(),
            pet = state().pets.find((p) => p.config_id === 500214),
            sync = out.find((p) => p.id === protocol.byName.get('CSProtoAchievementSync').id),
            petSync = out.find((p) => p.id === protocol.byName.get('CSProtoPetInfoSync').id),
            ack = out.find((p) => p.id === protocol.byName.get('CSProtoGMCommand').id)
        assert.deepEqual(pet.labor_infos, [{ labor_id: 1, labor_grade: 50, upper_labor_grade: 50, labor_exp: 0 }])
        assert(sync && petSync && ack)
        assert(out.indexOf(petSync) < out.indexOf(sync))
        assert(out.indexOf(sync) < out.indexOf(ack))
        const wire = decode(sync).achievements.find((row) => row.id === 2060003)
        assert.deepEqual(wire.count, [1])
        assert.equal(wire.finish_time, '1800000000')
        assert.equal(raw(state()), 1)
        assert.equal(raw(state(), [15026, 1, 65, 1]), 0)
        const boundary = structuredClone(state())
        boundary.pets = [structuredClone(pet)]
        boundary.pets[0].labor_infos[0].labor_grade = 40
        boundary.pets[0].labor_infos[0].upper_labor_grade = 100
        assert.equal(
            raw(boundary),
            0,
            'strictly exceeds40 follows the current description; ceiling is not current score',
        )
        boundary.pets[0].labor_infos[0].labor_grade = 41
        assert.equal(raw(boundary), 1)
        boundary.pets[0].labor_infos[0].labor_grade = 99
        assert.equal(raw(boundary), 1, 'valid retained scores are not clamped to the initial species range')
        const foreign = structuredClone(state())
        foreign.pets = [{ ...pet, guid: permanentPetGuid(session.id + 1, 1) }]
        assert.equal(raw(foreign), 0)
        const temporary = structuredClone(state())
        temporary.trialGroup = { pets: [{ guid: pet.guid }] }
        assert.equal(raw(temporary), 0)
        const duplicate = structuredClone(state())
        duplicate.pets = [structuredClone(pet), structuredClone(pet)]
        assert.equal(raw(duplicate), 0)
        const two = structuredClone(state())
        two.pets = [pet, { ...structuredClone(pet), guid: permanentPetGuid(session.id, 2) }]
        assert.equal(raw(two, [15026, 1, 40, 2]), 2)
        const facts = new Map()
        assert.equal(raw(two, [15026, 1, 40, 1], facts), 2)
        assert.equal(raw(two, [15026, 3, 40, 1], facts), 0, 'work-type selectors do not share cached scalar counts')
        assert.deepEqual(state().pets.find((p) => p.guid === pet.guid).labor_infos, pet.labor_infos)
        call('AchievementReward', { u32: 2060003 })
        const completed = structuredClone(state().achievements.entries[2060003]),
            saved = disk()
        assert.equal(completed.claimed, true)
        assert.deepEqual(JSON.parse(saved.state).achievements.entries[2060003], completed)
        call('AchievementReward', { u32: 2060003 })
        assert.deepEqual(state().achievements.entries[2060003], completed)
        const removed = structuredClone(state())
        removed.pets = []
        assert.equal(raw(removed), 0)
        assert.equal(
            achievementSnapshot(tables, removed, 1800000001).achievements.find((r) => r.id === 2060003).finish_time,
            '1800000000',
        )
        assert.deepEqual(removed.achievements.entries[2060003], completed)
        const resumed = {}
        call('EnterGame', { open_id: name }, resumed)
        assert.deepEqual(store.load(resumed.id).state.achievements.entries[2060003], completed)
        assert.deepEqual(
            store.load(resumed.id).state.pets.find((p) => p.guid === pet.guid).labor_infos,
            pet.labor_infos,
        )
    } finally {
        store.close()
    }
})
