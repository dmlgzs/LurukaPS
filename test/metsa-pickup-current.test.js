import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'

test('Metsa counts fresh native contact markers for both seeds, preserves ordinary healing and atomically saves milestones', () => {
    const f = petModelFixture('metsa-pickup-current'),
        state = () => f.state(),
        total = () => state().metsaPickupProgress?.total ?? '0',
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030063,
        target = f.tables.find('achievement', goal).param
    let ms = 1800000000000,
        summonIndex = 0
    f.game.clock = () => Math.floor(ms / 1000)
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [107002, 107001] })
            const metsa = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                picker = s.player.heros_info.heros.find((h) => h.conf_id === 107001),
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: metsa.guid, pet_id: '0' },
                { hero_id: picker.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = picker.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const metsa = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            picker = state().player.heros_info.heros.find((h) => h.conf_id === 107001),
            uid = (n, owner = f.session.id) => String((BigInt(owner) << 32n) | (60000n << 16n) | BigInt(n)),
            summon = (config) => {
                const packets = f.call('CreateSummon', {
                    unit_id: metsa.guid,
                    summon_info: { unit_id: '0', summon_type: 2, config_id: config, skill_id: 10700213 },
                    verify_info: {
                        battle_index: String((BigInt(f.session.id) << 32n) | BigInt(++summonIndex)),
                        op_time: String(ms),
                    },
                })
                const p = packets.find((packet) => packet.id === f.protocol.byName.get('SCProtoCreateSummon').id)
                return f.protocol.decode(f.protocol.byName.get('SCProtoCreateSummon').rsp, p.payload).unit_id
            },
            marker = (n, overrides = {}) => ({
                id: uid(n),
                op: 1,
                item: 480041,
                config: 480041001,
                owner: metsa.guid,
                to: picker.guid,
                ...overrides,
            }),
            packet = (events) => {
                const dictionary = [],
                    ref = (value) => {
                        const text = String(value)
                        if (!dictionary.includes(text)) dictionary.push(text)
                        return dictionary.indexOf(text) + 1
                    },
                    rows = events.map((row) => {
                        const element_info = { op: row.op, tar_id: String(ref(row.to)), uniqueId: String(ref(row.id)) }
                        if ([1, 7, 10].includes(row.op))
                            element_info.buff = {
                                cfg_id: ref(row.config),
                                attacker_id: String(ref(row.owner)),
                                source_id: String(ref(row.owner)),
                                creator_id: String(ref(row.creator ?? row.owner)),
                                executor_id: String(ref(row.to)),
                                from_type: 0,
                                from_params: 10700213,
                                source_behavior_id: String(row.sourceParam ?? row.item),
                                begin_time: '0',
                            }
                        element_info.verify_info = {
                            source_type: row.sourceType ?? 1,
                            source_id: String(row.item),
                            related_index: '0',
                            op_time: '0',
                        }
                        return { element_info }
                    })
                return { base_time: String(++ms), uint64_dic: dictionary, battle_info: rows }
            },
            contact = (...events) => f.call('BattleInfoReduce', packet(events))
        const energySeed = summon(480041)
        assert.equal(total(), '0', 'creating a seed is not picking it up')
        f.call('RemoveSummon', { unit_id: energySeed, op: 0, op_time: String(ms) })
        assert.equal(total(), '0', 'removal does not distinguish pickup from timeout or replacement')
        const healthSeed = summon(480042)
        contact(marker(1, { op: 10 }))
        contact(marker(2, { op: 7 }))
        contact(marker(3, { sourceType: 0 }))
        contact(marker(4, { sourceParam: 0 }))
        contact(marker(5, { creator: healthSeed }))
        contact(marker(6, { owner: picker.guid }))
        contact(marker(7, { id: uid(7, f.session.id + 1) }))
        assert.equal(total(), '0', 'copies, combines, guessed item GUIDs and foreign owners do not prove contact')
        const first = marker(8, { item: 480042, config: 480042001 }),
            sqlBefore = disk()
        contact(first)
        assert.equal(total(), '1', 'another active hero can pick up the Metsa-owned health seed')
        assert(
            state().metsaPickupProgress.nativeReceipt.counter > 0x7fffffff,
            'the unsigned time seed is not a31-bit skill counter',
        )
        assert.deepEqual(disk(), sqlBefore)
        const once = structuredClone(state().metsaPickupProgress)
        contact(first)
        contact({ ...first, op: 2 })
        contact(first)
        assert.deepEqual(state().metsaPickupProgress, once, 'delete then replay must not erase the native receipt')
        contact(marker(9, { to: metsa.guid }))
        assert.equal(total(), '2', 'the energy contact marker counts independently of SP or the picker hero')
        contact(marker(10, { to: metsa.guid }))
        assert.equal(total(), '3', 'Cover creates a new pickup marker rather than blocking on the older instance')
        f.store.transact(f.session.id, 0, (s) => {
            s.player.heros_info.battle_infos.find((h) => h.hero_id === picker.guid).hp = 1
        })
        f.call('BattleInfoReduce', {
            base_time: String(++ms),
            uint64_dic: [metsa.guid, picker.guid, '10700213'],
            battle_info: [
                { hurt_info: { from_id: '1', tar_id: '2', skill_id: 3, hp_change: 5, real_damage: 5, dmg_inc_id: 99 } },
            ],
        })
        assert.equal(state().player.heros_info.battle_infos.find((h) => h.hero_id === picker.guid).hp, 6)
        assert.equal(total(), '3', 'a later healing tick is not another pickup')
        f.call('RemoveSummon', { unit_id: healthSeed, op: 0, op_time: String(ms) })
        assert.equal(total(), '3')
        f.store.transact(f.session.id, 0, (s) => {
            s.metsaPickupProgress = { ...s.metsaPickupProgress, total: String(target - 1) }
        })
        const final = packet([marker(11), marker(12, { item: 480042, config: 480042001 })]),
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp,
            beforeRevision = state().metsaPickupProgress.revision
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === target)) {
                intercepted = true
                throw Error('metsa-pickup-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('BattleInfoReduce', final), /metsa-pickup-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const frames = f.call('BattleInfoReduce', final)
        assert.equal(total(), String(target + 1))
        assert.equal(state().metsaPickupProgress.revision, beforeRevision + 1, 'two contacts aggregate once per report')
        assert.equal(state().metsaPickupProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).metsaPickupProgress.total, String(target + 1))
        assert(
            frames.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((r) => r.id === goal),
            ),
        )
        f.call('BattleInfoReduce', final)
        assert.equal(total(), String(target + 1))
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(total(), String(target + 1))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
