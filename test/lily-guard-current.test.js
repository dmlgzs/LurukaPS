import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import {
    qualifyCurrentCombatWorld,
    fundCurrentCombatActors,
    currentFixedGroup,
} from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'

test('Lily counts only will-parent automatic success markers including inheritance and atomically saves milestones', () => {
    const f = petModelFixture('lily-guard-current'),
        state = () => f.state(),
        total = () => state().lilyGuardProgress?.total ?? '0',
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030059,
        target = f.tables.find('achievement', goal).param
    let ms = 1800000000000,
        counter = 10,
        element = 100
    f.game.clock = () => Math.floor(ms / 1000)
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [102001, 107002] })
            const lily = s.player.heros_info.heros.find((h) => h.conf_id === 102001),
                other = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: lily.guid, pet_id: '0' },
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = lily.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const lily = state().player.heros_info.heros.find((h) => h.conf_id === 102001),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            native = () => String((BigInt(f.session.id) << 32n) | BigInt(++counter)),
            uid = () => String((BigInt(f.session.id) << 32n) | (60000n << 16n) | BigInt(++element)),
            event = (overrides = {}) => ({
                id: uid(),
                config: 62,
                owner: lily,
                recipient: lily,
                skill: 10200112,
                op: 1,
                type: 2,
                verification: native(),
                related: '0',
                ...overrides,
            }),
            packet = (events) => {
                const dictionary = [],
                    ref = (value) => {
                        const text = String(value)
                        if (!dictionary.includes(text)) dictionary.push(text)
                        return dictionary.indexOf(text) + 1
                    }
                const rows = events.map((row) => ({
                    element_info: {
                        op: row.op,
                        tar_id: String(ref(row.recipient.guid)),
                        uniqueId: String(ref(row.id)),
                        ...(row.parent ? { parentUniqueId: String(ref(row.parent)) } : {}),
                        buff: {
                            cfg_id: ref(row.config),
                            attacker_id: String(ref(row.owner.guid)),
                            source_id: String(ref(row.owner.guid)),
                            creator_id: String(ref(row.owner.guid)),
                            executor_id: String(ref(row.recipient.guid)),
                            from_type: 3,
                            from_params: row.skill,
                            begin_time: '0',
                        },
                        verify_info: {
                            battle_index: row.verification,
                            related_index: String(ref(row.related)),
                            source_type: row.type,
                            source_id: '100',
                            op_time: '0',
                        },
                    },
                }))
                return { base_time: String(++ms), uint64_dic: dictionary, battle_info: rows }
            },
            report = (...events) => f.call('BattleInfoReduce', packet(events))
        const enemy = currentFixedGroup(f.tables, state(), { minHp: 100 }).ids[0]
        f.call('PerfectDefense', { uuid: lily.guid, target_uuid: enemy })
        assert.equal(total(), '0', 'generic perfect defense alone is not an automatic will guard')
        report(event({ type: 1 }))
        report(event({ parent: uid() }))
        assert.equal(total(), '0', 'manual marker or missing will trigger cannot count')
        const will = event({ config: 102001421, type: 1 }),
            parent = event({ config: 102001110, parent: will.id, related: will.verification })
        report(will, parent)
        assert.equal(total(), '0', 'arming the will trigger is not success')
        const first = event({ parent: parent.id, related: parent.verification }),
            sqlBefore = disk()
        report(first)
        assert.equal(total(), '1')
        assert.deepEqual(disk(), sqlBefore)
        const once = structuredClone(state().lilyGuardProgress)
        report(first)
        assert.deepEqual(state().lilyGuardProgress, once)
        const inheritedWill = event({ config: 102001424, recipient: other, skill: 10200113, type: 1 }),
            inherited = event({
                config: 102001420,
                recipient: other,
                skill: 10200113,
                parent: inheritedWill.id,
                related: inheritedWill.verification,
            })
        report(inheritedWill, inherited)
        report(
            event({
                parent: inherited.id,
                related: inherited.verification,
                recipient: other,
                skill: inherited.skill,
                op: 10,
            }),
        )
        report(event({ parent: inherited.id, related: inherited.verification, skill: inherited.skill }))
        assert.equal(total(), '1', 'remote replay and mismatched recipient do not inherit the counter')
        const inheritedSuccess = event({
            parent: inherited.id,
            related: inherited.verification,
            recipient: other,
            skill: inherited.skill,
        })
        report(inheritedSuccess)
        assert.equal(total(), '2', 'the active Lily source receives credit when a different active hero guards')
        const otherParent = event({ config: 102001420, owner: other, recipient: other, skill: 10700212 })
        report(
            otherParent,
            event({
                parent: otherParent.id,
                related: otherParent.verification,
                owner: other,
                recipient: other,
                skill: otherParent.skill,
            }),
        )
        assert.equal(total(), '2')
        f.store.transact(f.session.id, 0, (s) => {
            s.world.bulletSourceEpoch = (s.world.bulletSourceEpoch ?? 0) + 1
            delete s.combat.elements[inheritedSuccess.id]
        })
        report(inheritedSuccess)
        assert.equal(total(), '2', 'a scene-epoch change must not reset same-connection native receipts')
        f.store.transact(f.session.id, 0, (s) => {
            s.lilyGuardProgress = { ...s.lilyGuardProgress, total: String(target - 1) }
        })
        const final = packet([
                event({
                    parent: inherited.id,
                    related: inherited.verification,
                    recipient: other,
                    skill: inherited.skill,
                }),
            ]),
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === target)) {
                intercepted = true
                throw Error('lily-guard-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('BattleInfoReduce', final), /lily-guard-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const frames = f.call('BattleInfoReduce', final)
        assert.equal(total(), String(target))
        assert.equal(state().lilyGuardProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).lilyGuardProgress.total, String(target))
        assert(
            frames.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((r) => r.id === goal),
            ),
        )
        f.call('BattleInfoReduce', final)
        assert.equal(total(), String(target))
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
