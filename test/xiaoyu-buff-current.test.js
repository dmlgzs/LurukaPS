import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'

test('Xiaoyu gains count fresh native burst instances rather than stack, combine or remote synchronization, with atomic milestone receipts', () => {
    const f = petModelFixture('xiaoyu-buff-current'),
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030064,
        target = f.tables.find('achievement', goal).param
    let connection = f.session,
        time = 1800000000000n
    const call = (name, request) => f.call(name, request, connection)
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported, '16065 must use the shared finish engine')
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [101010, 107002] })
            const selected = s.player.heros_info.heros.find((h) => h.conf_id === 101010),
                other = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: selected.guid, pet_id: '0' },
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = selected.guid
        })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const selected = state().player.heros_info.heros.find((h) => h.conf_id === 101010),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            uid = (index, owner = f.session.id, seed = 50000) =>
                ((BigInt(owner) << 32n) | (BigInt(seed) << 16n) | BigInt(index)).toString(),
            event = (id, op = 1, cfg = 101010129, to = selected.guid, executor = to) => {
                const dictionary = [],
                    ref = (value) => {
                        const text = String(value)
                        if (!dictionary.includes(text)) dictionary.push(text)
                        return dictionary.indexOf(text) + 1
                    },
                    element_info = { tar_id: String(ref(to)), uniqueId: String(ref(id)), op }
                if ([1, 7, 10].includes(op))
                    element_info.buff = {
                        cfg_id: ref(cfg),
                        executor_id: String(ref(executor)),
                        attacker_id: String(ref(executor)),
                        creator_id: String(ref(executor)),
                        begin_time: '0',
                    }
                return call('BattleInfoReduce', {
                    base_time: String(++time),
                    uint64_dic: dictionary,
                    battle_info: [{ element_info }],
                })
            }
        event(uid(1), 1, 101010115)
        event(uid(2), 10)
        event(uid(2), 1)
        event(uid(3), 7)
        event(uid(4), 1, 101010129, other.guid)
        event(uid(5), 1, 101010129, selected.guid, other.guid)
        const foreign = uid(1, f.session.id + 1)
        event(foreign)
        assert(state().combat.elements[foreign], 'optional provenance rejection must not reject the effect')
        assert.equal(
            state().xiaoyuBuffProgress,
            undefined,
            'counter stacks, synchronization and other actors are not acquisitions',
        )
        const sqlBeforeOrdinary = disk()
        event(uid(6))
        assert.equal(state().xiaoyuBuffProgress.total, '1')
        assert(
            state().xiaoyuBuffProgress.nativeReceipt.counter > 0x7fffffff,
            'native time seed is unsigned, not a signed skill-start counter',
        )
        assert.deepEqual(disk(), sqlBeforeOrdinary)
        const once = structuredClone(state().xiaoyuBuffProgress)
        event(uid(6))
        event(uid(6), 2)
        event(uid(6))
        assert.deepEqual(state().xiaoyuBuffProgress, once, 'deleting the live cache does not erase the native receipt')
        f.store.transact(f.session.id, 0, (s) => {
            s.world.bulletSourceEpoch = (s.world.bulletSourceEpoch ?? 0) + 1
            delete s.combat.elements[uid(6)]
        })
        event(uid(6))
        assert.deepEqual(
            state().xiaoyuBuffProgress,
            once,
            'the same connection retains its native UID across scene epochs',
        )
        event(uid(7))
        assert.equal(state().xiaoyuBuffProgress.total, '2')
        f.store.transact(f.session.id, 0, (s) => {
            s.xiaoyuBuffProgress = { ...s.xiaoyuBuffProgress, total: String(target - 1) }
        })
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((r) => r.id === goal && r.count[0] === target)) {
                intercepted = true
                throw Error('xiaoyu-buff-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => event(uid(8)), /xiaoyu-buff-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const frames = event(uid(8))
        assert.equal(state().xiaoyuBuffProgress.total, String(target))
        assert.equal(state().xiaoyuBuffProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).xiaoyuBuffProgress.total, String(target))
        assert(
            frames.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((r) => r.id === goal),
            ),
        )
        event(uid(8), 2)
        event(uid(7), 2)
        event(uid(7))
        assert.equal(state().xiaoyuBuffProgress.total, String(target))
        event(uid(9))
        assert.equal(state().xiaoyuBuffProgress.total, String(target + 1))
        assert.equal(state().xiaoyuBuffProgress.noticeRevision, 1)
        call('AchievementReward', { u32: goal })
        connection = {}
        call('EnterGame', { open_id: f.name })
        assert(state().achievements.entries[goal].claimed)
        assert.equal(state().xiaoyuBuffProgress.total, String(target + 1))
        const newProcessUid = uid(1, f.session.id, 1)
        event(newProcessUid, 10)
        assert.equal(state().xiaoyuBuffProgress.total, String(target + 1))
        event(uid(2, f.session.id, 1))
        assert.equal(
            state().xiaoyuBuffProgress.total,
            String(target + 2),
            'a fresh connection can use a fresh native index seed',
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
