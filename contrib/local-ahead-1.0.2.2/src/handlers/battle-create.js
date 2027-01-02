import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'

// 10000 BattleCreate {conf_id, debug_arg, type, entry, tower_id, order,
// backstab, rogue, battle_campaign_obj} -> SCBattleCreate.
//
// The server runs battle state for world, dungeon and arena flows through
// their own entry points (playable runs, abyss, KiboDuel, entrust), but it has
// no generic battle-instance factory: nothing builds SCBattleCreate's FightInfo,
// formations, morale or battle endpoint, and no client table maps every conf_id
// to one. The handler proves the configuration exists and refuses instead of
// returning an empty battle that the client would enter.
export function registerBattleCreate(on) {
    on('BattleCreate', (c, r) => {
        const conf = r.conf_id ?? 0
        ensure(Number.isInteger(conf) && conf > 0, 'Invalid battle configuration id')
        ensure(c.tables.find('battle', conf), 'Unknown battle configuration', ErrorCode.BattleTypeFail)
        ensure(typeof (r.backstab ?? false) === 'boolean', 'Invalid battle backstab flag')
        for (const key of ['debug_arg', 'type', 'entry', 'tower_id', 'order', 'rogue', 'battle_campaign_obj'])
            ensure(Number.isInteger(r[key] ?? 0) && (r[key] ?? 0) >= 0, `Invalid battle ${key}`)
        ensure(false, 'Generic battle creation is not modeled', ErrorCode.FunctionClosed)
    })
}
