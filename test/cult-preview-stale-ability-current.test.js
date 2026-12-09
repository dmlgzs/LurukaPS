import test from 'node:test'
import assert from 'node:assert/strict'
import reports from './fixtures/cult-preview-stale-ability-reports.json' with { type: 'json' }
import { permanentFixture } from './growup-permanent-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { heroModules } from '../src/battle.js'

// Rebind logged actor/native-index ownership to this private test account,
// preserving template IDs, row order, dictionary positions and configuration.
function rebound(vector, owner) {
    const request = structuredClone(vector.request),
        original = BigInt(vector.sourceAccount),
        bind = (value) => {
            const n = BigInt(value)
            if (n >> 56n > 0n && (n & 0xffffffffn) === original) return String((n & ~0xffffffffn) | BigInt(owner))
            if (n >> 32n === original) return String((BigInt(owner) << 32n) | (n & 0xffffffffn))
            return value
        }
    request.uint64_dic = request.uint64_dic.map(bind)
    for (const row of request.battle_info)
        if (row.element_info?.verify_info?.battle_index)
            row.element_info.verify_info.battle_index = bind(row.element_info.verify_info.battle_index)
    return request
}
const snapshot = (f) => ({
    state: structuredClone(f.state()),
    pending: structuredClone([...f.store.pending]),
    sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
})

test('5989 publishes current Player abilities before new actors and10705 drains all three stale preview report shapes without granting old powers', () => {
    const f = permanentFixture('cult-stale-ability-reports-current')
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(3, 125)
        f.call('GetTrialGroup', { u32: 60001 })
        const reused = f.state().cultTrialPreparation.heroes.map((h) => h.guid)
        f.atTrial(3, 1000)
        f.call('GetTrialGroup', { u32: 60001 })
        const old = f.state().cultTrialPreparation
        assert(old.heroes.every((h) => h.hero_lv === 80))
        f.call('ActivityGrowUpResetReq', { activity_id: 60001 })
        f.start()
        f.atTrial(3, 125)
        const packets = f.call('GetTrialGroup', { u32: 60001 }),
            before = f.state(),
            prep = before.cultTrialPreparation,
            decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
            trialId = f.protocol.byName.get('CSProtoTrialDatas').id,
            newActors = packets.findIndex(
                (p) =>
                    p.id === trialId && decode(p).trial_heros?.some((h) => prep.heroes.some((a) => a.guid === h.guid)),
            ),
            ability = packets.findLastIndex((p) => p.id === 9201)
        assert(prep.heroes.every((h) => h.hero_lv === 40))
        assert(old.pets.every((p) => before.retiredTrialActors.includes(p.guid)))
        assert.deepEqual(
            prep.heroes.map((h) => h.guid),
            reused,
        )
        assert(prep.heroes.every((h) => !before.retiredTrialActors.includes(h.guid)))
        assert(
            ability >= 0 && ability < newActors,
            'native Player inheritance registry must be updated before construction',
        )
        const issued = new Set(before.cultAbilityElements.elements.map((e) => e.element_conf_id))
        assert.deepEqual(issued, new Set([16001023, 16001027, 16001031]))
        for (const vector of reports) f.call('BattleInfoReduce', rebound(vector, f.session.id))
        const after = f.state(),
            gameplay = (state) => ({
                player: state.player,
                pets: state.pets,
                elements: state.combat.elements,
                entities: state.combat.entities,
                skills: state.combat.skills,
                reports: state.combat.report_count,
                powers: state.cultAbilityElements,
            })
        assert.deepEqual(
            gameplay(after),
            gameplay(before),
            'expired/retired reports cannot create combat, permanent stats or new abilities',
        )
        const origins = Object.values(after.cultTrialPreparation.ability_origins ?? {})
        assert.deepEqual(origins, [], 'all logged additions target the retired80-level roster and grant no new origins')
        // A reissued40-level GUID remains valid for real initialization;
        // old80-level actor reports must not swallow or authorize this report.
        f.call('BattleInfoReduce', {
            base_time: '1800000000000',
            uint64_dic: [prep.heroes[0].guid, ((24n << 56n) | BigInt(f.session.id)).toString(), '16001031', '99801'],
            battle_info: [
                {
                    element_info: {
                        op: 1,
                        tar_id: '1',
                        uniqueId: '4',
                        buff: {
                            cfg_id: 3,
                            attacker_id: '2',
                            executor_id: '1',
                            source_id: '2',
                            creator_id: '2',
                            from_type: 1,
                            from_params: 0,
                        },
                    },
                },
            ],
        })
        assert.equal(f.state().cultTrialPreparation.ability_origins['99801'].root, 16001031)
        assert(Object.values(f.state().cultTrialPreparation.ability_origins).every((origin) => issued.has(origin.root)))
        const actor = prep.heroes[0].guid,
            player = ((24n << 56n) | BigInt(f.session.id)).toString(),
            invalid = {
                base_time: '1800000000000',
                uint64_dic: [actor, player, '16001128', '99901', '99902'],
                battle_info: [
                    {
                        element_info: {
                            op: 1,
                            tar_id: '1',
                            uniqueId: '4',
                            parentUniqueId: '5',
                            buff: {
                                cfg_id: 3,
                                attacker_id: '2',
                                executor_id: '1',
                                source_id: '2',
                                creator_id: '2',
                                from_type: 1,
                                from_params: 0,
                            },
                            verify_info: { source_type: 2, source_id: '750' },
                        },
                    },
                ],
            }
        const frozen = snapshot(f)
        assert.throws(() => f.call('BattleInfoReduce', invalid), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(
            snapshot(f),
            frozen,
            '750 is not a whitelist for a currently active child with no proven parent',
        )
        invalid.uint64_dic[2] = '16001999'
        assert.throws(() => f.call('BattleInfoReduce', invalid), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(snapshot(f), frozen, 'unknown configurations are still rejected atomically')
        const hero = prep.heroes[0],
            skills = heroModules(f.tables, f.state(), hero)
                .modules.flatMap((m) => m.sub_modules)
                .flatMap((s) => s.skills?.skills ?? []),
            attack = skills.find((s) => s.skill_slot === 1),
            passive = skills.find((s) =>
                [6, 7].includes(f.tables.get('skillsub_logic').find((r) => r.skillId === s.skill_id)?.skillLogicType),
            )
        assert(attack && passive)
        assert.throws(
            () =>
                f.call('SkillStart', {
                    unit_id: hero.guid,
                    skill: { skill_id: attack.skill_id },
                    verify_info: { battle_index: '99' },
                }),
            { code: ErrorCode.InvalidArgument },
        )
        f.call('SkillStart', {
            unit_id: hero.guid,
            skill: { skill_id: passive.skill_id },
            verify_info: { battle_index: '100' },
        })
        f.call('SkillStop', {
            unit_id: hero.guid,
            skill_id: String(passive.skill_id),
            verify_info: { battle_index: '0' },
        })
        assert.deepEqual(
            gameplay(f.state()),
            gameplay(before),
            'preview initialization never grants an active cast or combat actor',
        )
        assert.equal(f.state().cultTrial, undefined)
    } finally {
        f.store.close()
    }
})
