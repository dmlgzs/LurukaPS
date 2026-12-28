import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { heroSkillSlotBindings } from '../src/battle.js'

test('solo material member follows control and accepted damage without duplicating an unchanged report', () => {
    const f = materialServerFixture('solo-member-current', { layoutVersion: 5 })
    const rows = (frames, id) =>
        frames.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    try {
        const player_id = f.state().player.basic_info.id
        f.store.transact(player_id, 0, (s) => {
            fundCurrentCombatActors(f.tables, s, { heroes: [107002] })
            const m = s.player.group_mgrs.find((x) => x.type === 1)
            const g = m.groups.find((x) => x.id === m.cur_group)
            const partner = s.player.heros_info.heros.find((x) => x.conf_id === 107002)
            g.heros = [
                { hero_id: g.control, pet_id: '0' },
                { hero_id: partner.guid, pet_id: '0' },
            ]
        })
        const opening = f.begin(10201)
        assert.deepEqual(rows(opening, 9605), [{ player_id, status: 1 }])
        const base = rows(opening, 9567)[0]
        assert.deepEqual(rows(opening, 9577), base.player_attr_list)
        const order = opening.map((p) => p.id)
        assert(order.indexOf(9605) < order.indexOf(9567) && order.indexOf(9567) < order.indexOf(9577))
        const hero = f.state().player.heros_info.heros.find((x) => x.conf_id === 107002)
        const switchTo = () => f.call('SwitchWorldGroupControl', { type: 1, control: hero.guid })
        const changed = rows(switchTo(), 9577)
        assert.equal(changed.length, 1)
        assert.equal(changed[0].hero_id, 107002)
        assert.deepEqual(rows(switchTo(), 9577), [])
        f.advance()
        const stage = f.catalog.stages(10201, 'material').find((s) => s.index === f.run().stage_index)
        const [enemy] = f.living(stage.row.id)
        assert(enemy)
        const hit = () =>
            f.call('BattleInfoReduce', {
                base_time: '1800000000200',
                uint64_dic: [enemy.uuid, hero.guid],
                battle_info: [
                    { hurt_info: { from_id: '1', tar_id: '2', hp_change: -7, delta_sp: -100, dmg_inc_id: 23 } },
                ],
            })
        const encode = f.protocol.encode
        const before = structuredClone(f.state())
        try {
            f.protocol.encode = function (name, ...args) {
                if (name === this.byId.get(9577).rsp) throw Error('member-codec')
                return encode.call(this, name, ...args)
            }
            assert.throws(hit, /member-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const damage = rows(hit(), 9577)
        assert.deepEqual(damage, [{ ...changed[0], hp: changed[0].hp - 7, sp: changed[0].sp - 1 }])
        assert.deepEqual(rows(hit(), 9577), [])
        const returned = rows(f.login(), 9567)[0]
        assert.deepEqual(returned.player_attr_list, damage)
        f.call('BattleInfoReduce', {
            base_time: '1800000000300',
            battle_info: [
                {
                    attr_change: {
                        uuid: hero.guid,
                        attrButeInfos: [
                            { attrId: 110, attr_values: [{ attr_type: 6, value: 10000 }] },
                            { attrId: 227, attr_values: [{ attr_type: 6, value: 0 }] },
                        ],
                    },
                },
            ],
        })
        f.call('PlayerHatredIncSync', { inc: true, info: { id: String(player_id), target_obj_ids: [enemy.uuid] } })
        f.advanceMs(5000)
        assert.deepEqual(rows(f.tick(), 9577), [{ ...damage[0], sp: damage[0].max_sp }])
        assert.deepEqual(rows(f.tick(), 9577), [])
        const [ultimate] = [...heroSkillSlotBindings(f.tables, f.state(), hero)].find(([, slots]) => slots.has(4))
        const cast = () =>
            f.call('SkillStart', {
                unit_id: hero.guid,
                skill: { skill_id: ultimate, slot: 0, begin_time: '1800000005000', cd_time_p: '1800000005000' },
                op_time: '1800000005000',
                verify_info: {
                    source_type: 0,
                    source_id: '0',
                    op_time: '1800000005000',
                    battle_index: String((BigInt(player_id) << 32n) + 1n),
                    related_index: '0',
                },
            })
        const beforeUltimate = structuredClone(f.state())
        try {
            f.protocol.encode = function (name, ...args) {
                if (name === this.byId.get(9577).rsp) throw Error('ultimate-notice-codec')
                return encode.call(this, name, ...args)
            }
            assert.throws(cast, /ultimate-notice-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), beforeUltimate)
        const spent = cast()
        assert.deepEqual(rows(spent, 9577), [{ ...damage[0], sp: 0 }])
        assert(rows(spent, 10009).some((p) => p.infos.some((i) => i.uuid === hero.guid && i.sp === 0)))
        assert.deepEqual(rows(cast(), 9577), [])
        const quit = f.call('MultiCampaignQuit')
        assert.deepEqual(rows(quit, 9605), [{ player_id, status: 3 }])
        assert(quit.findIndex((p) => p.id === 9605) < quit.findIndex((p) => p.id === 9511))
        assert.deepEqual(rows(quit, 9577), [])
    } finally {
        f.close()
    }
})
