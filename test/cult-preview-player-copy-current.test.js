import test from 'node:test'
import assert from 'node:assert/strict'
import reports from './fixtures/cult-preview-stale-ability-reports.json' with { type: 'json' }
import { permanentFixture } from './growup-permanent-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

function rebound(vector, owner) {
    const r = structuredClone(vector.request),
        old = BigInt(vector.sourceAccount),
        bind = (value) => {
            const n = BigInt(value)
            if (n >> 56n > 0n && (n & 0xffffffffn) === old) return String((n & ~0xffffffffn) | BigInt(owner))
            if (n >> 32n === old) return String((BigInt(owner) << 32n) | (n & 0xffffffffn))
            return value
        }
    r.uint64_dic = r.uint64_dic.map(bind)
    for (const row of r.battle_info)
        if (row.element_info?.verify_info?.battle_index)
            row.element_info.verify_info.battle_index = bind(row.element_info.verify_info.battle_index)
    return r
}
const snapshot = (f) => ({
    state: structuredClone(f.state()),
    pending: structuredClone([...f.store.pending]),
    sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
})

test('10705 resolves current Player-to-pet cultivation copies with pooled750 verify data through observed parent and configured team tags', () => {
    const f = permanentFixture('cult-preview-player-copy-current')
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(3, 1000)
        f.call('GetTrialGroup', { u32: 60001 })
        const prep = f.state().cultTrialPreparation,
            player = ((24n << 56n) | BigInt(f.session.id)).toString(),
            packets = reports.map((v) => rebound(v, f.session.id)),
            child = structuredClone(packets[2]),
            parent = child.uint64_dic[2],
            root = {
                base_time: child.base_time,
                uint64_dic: [player, parent, '16001029'],
                battle_info: [
                    {
                        element_info: {
                            op: 1,
                            tar_id: '1',
                            uniqueId: '2',
                            buff: {
                                cfg_id: 3,
                                attacker_id: '1',
                                executor_id: '1',
                                source_id: '1',
                                creator_id: '1',
                                from_type: 1,
                                from_params: 0,
                            },
                            verify_info: { source_type: 6, source_id: '8', battle_index: '1' },
                        },
                    },
                ],
            }
        assert(prep.heroes.every((h) => h.hero_lv === 80))
        assert(f.state().cultAbilityElements.elements.some((e) => e.element_conf_id === 16001029))
        assert(prep.pets.some((p) => p.guid === child.uint64_dic[0]))
        assert(!f.state().retiredTrialActors?.includes(child.uint64_dic[0]))
        // This is the actual Player root admission, not an invented parent.
        f.call('BattleInfoReduce', root)
        const before = f.state(),
            gameplay = (s) => ({ player: s.player, pets: s.pets, combat: s.combat, issued: s.cultAbilityElements })
        for (const packet of packets) f.call('BattleInfoReduce', packet)
        const accepted = f.state().cultTrialPreparation.ability_origins[child.uint64_dic[1]]
        assert.equal(accepted.root, 16001029)
        assert.equal(accepted.config, 16001134)
        assert.equal(accepted.target, child.uint64_dic[0])
        assert.equal(accepted.via, 'player-team-copy')
        assert.equal(accepted.parent, parent)
        assert.equal(f.state().cultTrialPreparation.ability_origins[parent].target, player)
        assert.deepEqual(gameplay(f.state()), gameplay(before), 'preview copies grant no permanent or combat effects')

        const invalid = structuredClone(child)
        invalid.battle_info = [invalid.battle_info[0]]
        const frozen = snapshot(f),
            rejects = () => {
                assert.throws(() => f.call('BattleInfoReduce', invalid), { code: ErrorCode.InvalidArgument })
                assert.deepEqual(snapshot(f), frozen, 'failed lineage leaves state, pending and SQL unchanged')
            }
        invalid.uint64_dic[2] = '998877'
        rejects()
        invalid.uint64_dic[2] = parent
        invalid.uint64_dic[0] = prep.heroes[0].guid
        rejects() //1002 is pet-only; the same Player edge is not a hero copy.
        invalid.uint64_dic[0] = child.uint64_dic[0]
        invalid.uint64_dic[4] = '751'
        rejects() //750 really injects751, but observed parent16001029 does not.
        invalid.uint64_dic[4] = '16001134'
        invalid.battle_info[0].element_info.buff.from_params = 532067
        rejects()

        // A historical Player parent must not authorize a revoked ability.
        f.store.transact(f.session.id, 0, (s) => {
            s.cultAbilityElements.elements = s.cultAbilityElements.elements.filter(
                (e) => e.element_conf_id !== 16001029,
            )
        })
        const revoked = snapshot(f)
        assert.throws(() => f.call('BattleInfoReduce', child), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(snapshot(f), revoked)
    } finally {
        f.store.close()
    }
})
