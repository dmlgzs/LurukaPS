import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cult-archive-fixture.js'
import { temporaryHeroes, temporaryPets, activeFormationManager } from '../src/trial-actors.js'
import { ErrorCode } from '../src/error-codes.js'
import { heroModules, petModules } from '../src/battle.js'

test('prepared cultivation actors accept native read/passive initialization without becoming battle or owned actors', () => {
    const f = fixture('cult-preview-initialization-current'),
        snapshot = () => ({
            state: structuredClone(f.state()),
            pending: structuredClone([...f.store.pending]),
            sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        })
    try {
        f.start()
        // Isolated trustworthy examination-day checkpoint, not a full run.
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.cur_growup_trail_stage = 1
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10100101)))
        })
        f.call('GetTrialGroup', { u32: 60001 })
        const before = structuredClone(f.state()),
            roster = before.cultTrialPreparation,
            hero = roster.heroes[0],
            pet = roster.pets[0],
            // Native logic type6/7 distinguishes passive/value initialization;
            // the skill table category includes active attacks as well.
            skill = petModules(
                f.tables,
                before,
                pet,
                roster.heroes.map((h) => heroModules(f.tables, before, h)),
            )
                .modules.flatMap((m) => m.sub_modules)
                .flatMap((m) => m.skills?.skills ?? [])
                .find((s) =>
                    [6, 7].includes(
                        f.tables.get('skillsub_logic').find((row) => row.skillId === s.skill_id)?.skillLogicType,
                    ),
                )?.skill_id
        assert(skill, 'the published customized pet has a current passive')
        const query = f.call('RequestHeroElement', { u64s: [hero.guid] })
        assert.deepEqual(f.decode(query, 'CSProtoElementSync').add_elements, [])
        const start = {
            unit_id: pet.guid,
            skill: { skill_id: skill },
            op_time: '1800000000000',
            verify_info: { battle_index: '1', source_type: 0, source_id: '0' },
        }
        assert.equal(
            f.call('SkillStart', start).some((p) => p.id === 11100),
            false,
        )
        f.call('BattleInfoReduce', {
            uint64_dic: [pet.guid, '0', '9000001', String(skill * 100 + 1)],
            battle_info: [
                { element_info: { op: 3, tar_id: '1', uniqueId: '2', buff: { creator_id: '1' } } },
                {
                    element_info: {
                        op: 1,
                        tar_id: '1',
                        uniqueId: '3',
                        buff: {
                            cfg_id: 4,
                            creator_id: '1',
                            executor_id: '1',
                            attacker_id: '1',
                            from_type: 1,
                            from_params: skill,
                        },
                    },
                },
            ],
            base_time: '1800000000000',
        })
        f.call('SkillStop', {
            unit_id: pet.guid,
            skill_id: String(skill),
            op_time: '1800000000001',
            verify_info: { battle_index: '0', related_index: '0', source_type: 0, source_id: '0' },
        })
        assert.deepEqual(
            JSON.parse(JSON.stringify(f.state())),
            JSON.parse(JSON.stringify(before)),
            'preview initialization changes no persisted data; fast-path undefined scratch keys are not state',
        )
        const encode = f.protocol.encode,
            schema = f.protocol.byId.get(11151).rsp,
            checkpoint = snapshot()
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === schema) throw Error('preview-failure-vector-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('SkillFailVec', { unit_id: pet.guid }), /preview-failure-vector-codec/)
            assert.deepEqual(snapshot(), checkpoint)
        } finally {
            f.protocol.encode = encode
        }
        const fail = f.decode(f.call('SkillFailVec', { unit_id: pet.guid }), 'SCProtoSkillFailVec')
        assert.equal(fail.unit_id, pet.guid)
        assert.equal(fail.success, true)
        assert.deepEqual(fail.fail_vec, [])
        const ready = snapshot()
        assert.throws(() => f.call('SkillStart', { ...start, skill: { skill_id: 1 } }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(snapshot(), ready)
        assert.throws(
            () =>
                f.call('BattleInfoReduce', {
                    uint64_dic: [pet.guid, hero.guid],
                    battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1 } }],
                    base_time: '1800000000001',
                }),
            { code: ErrorCode.InvalidArgument },
        )
        assert.deepEqual(snapshot(), ready)
        assert.deepEqual(temporaryHeroes(f.state()), [])
        assert.deepEqual(temporaryPets(f.state()), [])
        assert.equal(activeFormationManager(f.state()).type, 1)
        assert.equal(f.state().cultTrial, undefined)
        assert.deepEqual(f.state().pets, before.pets)
        assert.deepEqual(f.state().player, before.player)
        f.call('EnterWorldMap', { map_id: 200, point_id: 20005 })
        assert.equal(f.state().cultTrialPreparation, undefined)
        const late = f.call('RequestHeroElement', { u64s: roster.heroes.map((hero) => hero.guid) })
        assert.deepEqual(
            f.decode(late, 'CSProtoElementSync').add_elements,
            [],
            'late initialization of retired preview actors has no effects',
        )
    } finally {
        f.store.close()
    }
})
