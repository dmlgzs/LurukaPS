import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('10705 accepts issued player ability and configured child on preview actors, without granting combat ownership', () => {
    const f = permanentFixture('cult-preview-ability-source')
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(1, 90)
        f.call('GetTrialGroup', { u32: 60001 })
        const before = f.state(),
            hero = before.cultTrialPreparation.heroes[0],
            player = ((24n << 56n) | BigInt(f.session.id)).toString()
        const buff = {
            cfg_id: 4,
            layer: 1,
            attacker_id: '3',
            executor_id: '1',
            source_id: '3',
            creator_id: '3',
            from_type: 1,
            from_params: 0,
        }
        const request = {
            uint64_dic: [hero.guid, '1001', player, '16001023', '0', '1002', '16001128'],
            battle_info: [
                { element_info: { op: 1, tar_id: '1', uniqueId: '2', buff } },
                {
                    element_info: {
                        op: 3,
                        tar_id: '1',
                        uniqueId: '5',
                        buff: { attacker_id: '3', executor_id: '1', source_id: '3', creator_id: '3' },
                    },
                },
                {
                    element_info: {
                        op: 1,
                        tar_id: '1',
                        uniqueId: '6',
                        parentUniqueId: '2',
                        buff: { ...buff, cfg_id: 7 },
                        verify_info: { source_type: 2, source_id: '16001023', related_index: '2' },
                    },
                },
            ],
            base_time: '1800000000000',
        }
        f.call('BattleInfoReduce', request)
        assert.equal(f.state().cultTrialPreparation.ability_origins['1002'].root, 16001023)
        assert.equal(f.state().cultTrial, undefined)
        assert.deepEqual(f.state().player, before.player)
        assert.deepEqual(f.state().pets, before.pets)
        const gameplay = (battle) => ({
            entities: battle.entities,
            elements: battle.elements,
            skills: battle.skills,
            reports: battle.report_count,
        })
        assert.deepEqual(
            gameplay(f.state().combat),
            gameplay(before.combat),
            'fast-path empty scratch maps do not create a battle effect, cast or damage report',
        )
        // A native child can be flushed separately from its accepted parent.
        f.call('BattleInfoReduce', { ...request, battle_info: [request.battle_info[2]], base_time: '1800000000001' })
        const damaged = structuredClone(request)
        damaged.uint64_dic[3] = '16001999'
        damaged.battle_info = [damaged.battle_info[0]]
        assert.throws(() => f.call('BattleInfoReduce', damaged), { code: ErrorCode.InvalidArgument })
    } finally {
        f.store.close()
    }
})
