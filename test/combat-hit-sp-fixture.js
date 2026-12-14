import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import {
    fundCurrentCombatActors,
    qualifyCurrentCombatWorld,
    currentFixedGroup,
} from './combat-normal-current-fixture.js'
import { grantRewards } from '../src/rewards.js'

export function hitSpFixture(name, { pets = false, heroIds = [199001, 108001], storage } = {}) {
    const f = materialServerFixture(name, storage),
        account = f.state().player.basic_info.id
    let heroes,
        petIds = [],
        targets,
        clock = 1800000000000,
        effect = 1000,
        damage = 0,
        cast = 0
    f.store.transact(account, 0, (state) => {
        qualifyCurrentCombatWorld(f.tables, state)
        fundCurrentCombatActors(f.tables, state, { heroes: heroIds })
        heroes = heroIds.map((id) => state.player.heros_info.heros.find((h) => h.conf_id === id).guid)
        if (pets) {
            const configs = [500072, 500093, 500258].slice(0, heroes.length)
            grantRewards(
                f.tables,
                state,
                configs.map((itemid) => ({ itemtype: 5, itemid, itemnum: 1 })),
            )
            petIds = configs.map((id) => state.pets.find((p) => p.config_id === id).guid)
            petIds.forEach((id, i) => {
                state.pets.find((p) => p.guid === id).hero_id = heroes[i]
                state.player.heros_info.heros.find((h) => h.guid === heroes[i]).pet_id = id
            })
        }
        const m = state.player.group_mgrs.find((m) => m.type === 1),
            g = m.groups.find((g) => g.id === m.cur_group)
        g.control = heroes[0]
        g.heros = heroes.map((hero_id, i) => ({ hero_id, pet_id: petIds[i] ?? '0' }))
        for (const h of state.player.heros_info.battle_infos) if (heroes.includes(h.hero_id)) h.sp = 0
        targets = currentFixedGroup(f.tables, state, { minSlots: 2, minHp: 30 }).ids
    })
    const advance = (ms) => {
        clock += ms
        f.advanceMs(ms)
    }
    advance(1000)
    const attributes = (id, values) =>
        f.call('BattleInfoReduce', {
            base_time: String(clock),
            battle_info: [
                {
                    attr_change: {
                        uuid: id,
                        attrButeInfos: Object.entries(values).map(([attrId, value]) => ({
                            attrId: Number(attrId),
                            attr_values: [{ attr_type: 6, value }],
                        })),
                    },
                },
            ],
        })
    for (const id of [...heroes, ...petIds]) attributes(id, { 105: 0, 110: 0, 226: 0, 227: 0, 228: 0 })
    const total = (id) => {
        const state = f.state(),
            hero = state.player.heros_info.battle_infos.find((h) => h.hero_id === id)
        return (
            (hero?.sp ?? state.combat.petSp?.[id] ?? 0) +
            ((state.combat.energyRemainders?.[id] ?? 0) + (state.combat.energyNaturalRemainders?.[id] ?? 0)) / 1000
        )
    }
    const start = (id = heroes[0], skill = 19900101, index) => {
        const key = index ?? ((BigInt(account) << 32n) + BigInt(++cast)).toString()
        const request = {
            unit_id: id,
            skill: { skill_id: skill },
            op_time: String(clock),
            verify_info: {
                source_type: 0,
                source_id: '0',
                battle_index: key,
                related_index: '0',
                op_time: String(clock),
            },
        }
        f.call('SkillStart', request)
        return request
    }
    const hit = ({
        owner = heroes[0],
        target = targets[0],
        cfg = 199001011,
        param = '9837213637',
        skill = 19900101,
        free = false,
        index,
        loss = -1,
        snapshotSp,
    } = {}) => {
        const uid = String(++effect),
            n = index ?? ++damage,
            request = {
                base_time: String(clock),
                uint64_dic: [owner, target, uid, String(cfg), String(skill)],
                battle_info: [
                    {
                        element_info: {
                            op: 1,
                            tar_id: '2',
                            uniqueId: '3',
                            buff: {
                                cfg_id: 4,
                                attacker_id: '1',
                                executor_id: '2',
                                source_id: '1',
                                creator_id: '1',
                                source_behavior_id: param,
                                from_type: 1,
                                from_params: skill,
                                begin_time: '0',
                                layer: 1,
                            },
                            verify_info: {
                                source_type: 1,
                                source_id: '1',
                                op_time: '0',
                                battle_index: String(2000 + effect),
                            },
                        },
                    },
                    ...(free ? [{ element_info: { op: 2, tar_id: '2', uniqueId: '3' } }] : []),
                    {
                        hurt_info: {
                            from_id: '1',
                            tar_id: '2',
                            element_uniqueId: '3',
                            skill_id: 5,
                            hp_change: loss,
                            from_sp: snapshotSp ?? Math.floor(total(owner)) * 100,
                            dmg_inc_id: n,
                        },
                    },
                ],
            }
        damage = Math.max(damage, n)
        const packets = f.call('BattleInfoReduce', request)
        assert(f.state().combat.breakDamageElements[uid], 'current common damage journal recorded the actual effect')
        return { request, packets, uid, index: n }
    }
    return { ...f, account, heroes, petIds, targets, total, start, hit, attributes, advance, time: () => clock }
}
