import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'

const near = (actual, expected) => assert(Math.abs(actual - expected) < 0.000002, `${actual} ~= ${expected}`)
test('instant SP executions reuse native recovery timers without rerolling, sharing defaults or replaying after a new cast', () => {
    const f = hitSpFixture('combat-direct-sp-current', { pets: true })
    let counter = 100,
        uid = 90000
    const effect = (cfg, owner, { param = '11658492915', op = 1 } = {}) => ({
        base_time: String(f.time()),
        uint64_dic: [owner, String(++uid), String(cfg)],
        battle_info: [
            {
                element_info: {
                    op,
                    tar_id: '1',
                    uniqueId: '2',
                    buff: {
                        cfg_id: 3,
                        attacker_id: '1',
                        executor_id: '1',
                        source_id: '1',
                        creator_id: '1',
                        source_behavior_id: param,
                        from_type: 1,
                        from_params: 19900101,
                        begin_time: '0',
                        layer: 1,
                    },
                    verify_info: {
                        source_type: 1,
                        source_id: '1',
                        op_time: '0',
                        battle_index: ((BigInt(f.account) << 32n) + BigInt(++counter)).toString(),
                    },
                },
            },
        ],
    })
    const apply = (request) => f.call('BattleInfoReduce', request)
    try {
        const [hero, other] = f.heroes,
            all = [...f.heroes, ...f.petIds],
            snapshot = () => all.map(f.total)
        f.attributes(hero, { 105: 5000, 228: 2500 })
        f.attributes(other, { 105: 5000, 228: 2500 })
        const first = effect(108001216, other)
        apply(first)
        near(f.total(other), 4.5) // 3 * (1 +105); no damage-specific228.
        for (const id of [hero, ...f.petIds]) near(f.total(id), 0) // shareType0 overrides hit defaults.
        apply(first)
        near(f.total(other), 4.5)
        f.start(other, 10800101)
        apply(first)
        near(f.total(other), 4.5, 'new active cast clears intervals, never execution receipts')
        const removed = structuredClone(first)
        removed.battle_info[0].element_info.op = 2
        apply(removed)
        const remote = effect(108001216, other, { op: 10 })
        apply(remote)
        near(f.total(other), 4.5, 'remote allocation is not a BeforeExecute success')
        f.start()
        const direct = effect(199001262, hero)
        apply(direct)
        near(f.total(hero), 1.5)
        f.hit({ cfg: 199001013, param: '11658492915' })
        near(f.total(hero), 1.5, 'zero-interval direct gain blocks same-source interval-limited damage gain')
        near(f.total(other), 4.5)
        const before = structuredClone(f.state()),
            pending = structuredClone([...f.store.pending]),
            encode = f.protocol.encode,
            next = effect(199001262, hero, { param: '9007199254740993' })
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10009).rsp) throw Error('direct-sp-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => apply(next), /direct-sp-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual([...f.store.pending], pending)
        } finally {
            f.protocol.encode = encode
        }
        apply(next)
        near(f.total(hero), 3)
        const prior = snapshot()
        // Another same-family table row exercises native global sharing through
        // the common dispatcher, without a character/config-specific branch.
        apply(effect(10103, hero, { param: '9007199254740994' }))
        near(f.total(hero), prior[0] + 1)
        near(f.total(other), prior[1] + 0.5)
        near(f.total(f.petIds[0]), prior[2] + 1)
        near(f.total(f.petIds[1]), prior[3] + 1)
    } finally {
        f.close()
    }
})
