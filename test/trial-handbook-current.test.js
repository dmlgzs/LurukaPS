import test from 'node:test'
import assert from 'node:assert/strict'
import { endingRewardFixture } from './growup-ending-reward-fixture.js'
import { currentTeachingFsmFixture } from './teaching-current-fsm-fixture.js'
import { preparePetHandbook, takePetHandbookSync } from '../src/pet-handbook.js'

test('11100 cultivation partner advances 13081 on an existing discovery without granting a specimen', (t) => {
    const f = endingRewardFixture('trial-handbook-skill')
    t.after(() => f.store.close())
    f.checkpoint(311)
    const id = 500220
    f.store.transact(f.session.id, 0, (s) => {
        s.petHandbook = {
            ...s.petHandbook,
            [id]: {
                pet_id: id,
                had: false,
                source: 5,
                lv: 1,
                rewarded_lv: 1,
                obtain_count: 0,
                survey_count: 0,
                report_reward_times: 0,
            },
        }
        s.petHandbookCasts = { [id]: 2 }
        preparePetHandbook(f.tables, s, { force: true })
        takePetHandbookSync(s, f.tables)
    })
    const req = { activity_id: 60002, trial_id: 311 }
    f.call('SelectCultTrial', req)
    f.call('EnterCultTrial', req)
    f.call('MultiCampaignPlayerLoaded')
    f.call('StartDungeonClientOk')
    const run = f.state().cultTrial
    const pet = run.pets.find((p) => p.config_id === id)
    const start = (p, index, skill = p.inherent_skills.find((row) => row.skill_slot === 206).skill_id) => {
        const time = String(1800000000000 + index * 18000)
        return f.call('SkillStart', {
            unit_id: p.guid,
            skill: { skill_id: skill, slot: 0, begin_time: time, cd_time_p: String(Number(time) + 18000) },
            op_time: time,
            verify_info: { op_time: time, battle_index: ((BigInt(f.session.id) << 32n) + BigInt(index)).toString() },
        })
    }
    const rows = (frames) =>
        frames
            .filter((p) => p.id === 11020)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).infos)
    assert.deepEqual(
        rows(
            start(
                run.pets.find((p) => p.config_id === 500639),
                1,
            ),
        ),
        [],
    )
    assert.equal(f.state().petHandbook[500639], undefined)
    const snapshot = structuredClone(f.state().petHandbook[id])
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(11020).rsp) throw Error('trial-handbook-encode')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => start(pet, 2), /trial-handbook-encode/)
    } finally {
        f.protocol.encode = encode
    }
    assert.deepEqual(f.state().petHandbook[id], snapshot)
    assert.equal(f.state().petHandbookCasts[id], 2)
    const check = (row, n) => {
        assert.equal(row.pet_id, id)
        assert.equal(row.had, false)
        assert.equal(row.source, 5)
        assert.equal(row.lv, 2)
        assert.equal(row.obtain_count, 0)
        assert.equal(row.report_reward_times, 0)
        assert.equal(row.survey_count, 0)
        assert.deepEqual(
            row.tasks.map((x) => [x.task_id, x.count]),
            [
                [1334, n],
                [1338, 0],
                [1345, 0],
            ],
        )
    }
    check(rows(start(pet, 2))[0], 3)
    assert.deepEqual(rows(start(pet, 2)), [])
    check(rows(start(pet, 3))[0], 4)
    assert.equal(f.state().recordPets?.includes(id) ?? false, false)
    assert.equal(
        f.state().pets.some((p) => p.config_id === id),
        false,
    )
    const next = {}
    const login = f.call('EnterGame', { open_id: f.name }, next)
    check(
        rows(login).find((row) => row.pet_id === id),
        4,
    )
    f.call('GMCommand', { command: Buffer.from('give 5 ' + id + ' 1').toString('base64') }, next)
    const owned = f.state().petHandbook[id]
    assert.equal(owned.had, true)
    assert.equal(owned.obtain_count, 1)
    assert.equal(owned.tasks.find((row) => row.task_id === 1334).count, 4)
})

test('11100 teaching trial increments only active discovered partner casts once', (t) => {
    const f = currentTeachingFsmFixture(205),
        { tables } = f
    t.after(() => f.store.close())
    const pet = f.state().trialGroup.pets[0],
        id = pet.config_id
    f.edit((s) => {
        s.petHandbook = {
            ...s.petHandbook,
            [id]: {
                pet_id: id,
                had: false,
                source: 5,
                lv: 1,
                rewarded_lv: 1,
                obtain_count: 0,
                survey_count: 0,
                report_reward_times: 0,
            },
        }
        preparePetHandbook(tables, s, { force: true })
        takePetHandbookSync(s, tables)
    })
    const time = '1800000000001'
    const start = () =>
        f.call('SkillStart', {
            unit_id: pet.guid,
            skill: {
                skill_id: pet.inherent_skills.find((s) => s.skill_slot === 206).skill_id,
                slot: 0,
                begin_time: time,
                cd_time_p: '1800000018001',
            },
            op_time: time,
            verify_info: {
                op_time: time,
                battle_index: ((BigInt(f.state().player.basic_info.id) << 32n) + 1n).toString(),
            },
        })
    const packet = start().find((p) => p.id === 11020)
    assert.ok(packet)
    const row = f.protocol.decode(f.protocol.byId.get(11020).rsp, packet.payload).infos.find((r) => r.pet_id === id)
    assert.equal(row.had, false)
    assert.equal(row.obtain_count, 0)
    assert.equal(row.survey_count, 0)
    assert.ok(
        row.tasks.some(
            (task) =>
                task.count === 1 &&
                tables.find('iconography_task', task.task_id).taskcondition.startsWith('13081|' + id + '|'),
        ),
    )
    assert.ok(!start().some((p) => p.id === 11020))
    assert.equal(f.state().petHandbookCasts[id], 1)
})
