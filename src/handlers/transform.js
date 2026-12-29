import { ensure } from './common.js'
import { readFormationManager, temporaryHeroes } from '../trial-actors.js'
import { livingFormationMember } from '../formation-vitals.js'
import { ErrorCode } from '../error-codes.js'
import { combatState } from '../combat-state.js'
import { clearSceneMount } from '../mounts.js'
import { playerTransformMode, playerTransformMaxHp } from '../player-transform-vitals.js'
import { retirePlayerTransform } from '../player-transform-state.js'

export function registerTransform(on, tables, store) {
    on('TransformStart', (c, r) => {
        const enemy = tables.find('enemy', r.tran_id)
        ensure(enemy && enemy.isUsable === 1 && enemy.unitId > 0, 'Invalid transform enemy')
        const manager = readFormationManager(c.state)
        const formation = manager?.groups.find((g) => g.id === manager.cur_group)
        ensure(formation && Array.isArray(formation.heros), 'No active transform formation', ErrorCode.GameConfig)
        // ReqStartKiBoTransform checks IsFormationAce before sending 10791.
        // Resolve the owner before allocating an instance or retiring the old one.
        const ids = formation.heros.map((slot) => slot.hero_id).filter((id) => id && id !== '0')
        ensure(ids.length, 'No active transform owner', ErrorCode.GroupHeroNotFound)
        const { hero, hp } = livingFormationMember(
            c,
            ids,
            formation.control,
            ErrorCode.CurGroupAllDead,
            temporaryHeroes(c.state),
        )
        const mode = playerTransformMode(tables, c.state, enemy.id)
        let transform = c.state.world.transform
        if (
            !transform ||
            transform.config_id !== enemy.id ||
            transform.owner_id !== hero.guid ||
            transform.mode_key !== mode.key
        ) {
            retirePlayerTransform(c.state)
            const sequence = store.nextSequence('transform-actor')
            ensure(sequence < 0x400000, 'Transform identity exhausted')
            // Local compatibility namespace, distinct from automatic summons
            // (>=0x800000). Official transform GUID layout remains unverified.
            const guid = ((17n << 56n) | (BigInt(0x400000 + sequence) << 32n) | BigInt(c.id)).toString()
            ensure(
                Number.isInteger(hero.hero_lv) && hero.hero_lv > 0,
                'Transform owner level unavailable',
                ErrorCode.GameConfig,
            )
            const maxHp = mode.use_server_hp ? playerTransformMaxHp(tables, enemy.id, hero.hero_lv) : undefined
            transform = {
                guid,
                config_id: enemy.id,
                owner_id: hero.guid,
                level: hero.hero_lv,
                hp: maxHp ?? hp,
                map_id: c.state.world.map_id,
                mode_key: mode.key,
                mode_source: mode.source,
                use_server_hp: mode.use_server_hp,
                ...(mode.use_server_hp ? { vitals_version: 1, max_hp: maxHp } : {}),
            }
            c.state.world.transform = transform
        }
        clearSceneMount(c.state)
        const battle = combatState(c.state, c.now)
        battle.entities[transform.guid] ??= {
            uuid: transform.guid,
            owner_id: transform.owner_id,
            hp: transform.hp,
            ...(transform.use_server_hp ? { max_hp: transform.max_hp } : {}),
            sp: 0,
            alive_state: transform.hp > 0 ? 0 : 1,
            transformed: true,
            updated_at: c.now,
        }
        if (transform.use_server_hp)
            c.pushBefore('CSProtoObjBattleInfoSync', {
                infos: [
                    { uuid: transform.guid, hp: transform.hp, sp: 0, alive_state: transform.hp > 0 ? 0 : 1, reason: 0 },
                ],
            })
        // Current06029a4e consumes these three fields and dispatches
        // the normal controllable-entity creation flow before the null ACK.
        c.pushBefore('CSProtoTransformSync', {
            cur_tran_id: transform.config_id,
            cur_level: transform.level,
            detail_data: { hero_id: transform.guid, hp: transform.hp, sp: 0, alive_state: transform.hp > 0 ? 0 : 1 },
        })
        return {}
    })
    on('TransformEnd', (c) => {
        retirePlayerTransform(c.state)
        c.pushBefore('CSProtoTransformSync', { cur_tran_id: 0 })
        return {}
    })
}
