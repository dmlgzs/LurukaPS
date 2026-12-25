import { ensure } from './handlers/common.js'
import { activeFormationManager } from './trial-actors.js'
import { readDraftField } from './dirty-rows.js'

// LOCAL GM overlay. Tables belongs to one server runtime; no flag, token or
// bonus module is stored in the player's JSON. Only the owning connection can
// change its draft, which is published after dispatch/encoding succeeds.
const runtimes = new WeakMap()
const submodule = 0x7ffffffe
function runtime(tables) {
    if (!runtimes.has(tables)) runtimes.set(tables, { owners: new Map(), current: null })
    return runtimes.get(tables)
}
export function withGmBattleSession(tables, session, operation) {
    const live = runtime(tables),
        previous = live.current,
        owner = live.owners.get(session.id),
        draft = {
            session,
            enabled: owner?.session === session && owner.enabled,
            catchGuaranteed: owner?.session === session && owner.catchGuaranteed,
        }
    live.current = draft
    try {
        const result = operation()
        if (session.entered)
            live.owners.set(session.id, {
                session,
                enabled: !!draft.enabled,
                catchGuaranteed: !!draft.catchGuaranteed,
            })
        return result
    } finally {
        live.current = previous
    }
}
export function releaseGmBattleSession(tables, session) {
    const live = runtimes.get(tables)
    if (live?.owners.get(session.id)?.session === session) live.owners.delete(session.id)
}
export function setGmBattleBoost(c, enabled) {
    const draft = runtime(c.tables).current
    ensure(draft?.session.entered && draft.session.id === c.id, 'GM boost requires the current game session')
    draft.enabled = enabled
}
export function setGmCatchGuaranteed(c, enabled) {
    const draft = runtime(c.tables).current
    ensure(draft?.session.entered && draft.session.id === c.id, 'GM catch override requires the current game session')
    ensure(typeof enabled === 'boolean', 'Invalid GM catch override')
    draft.catchGuaranteed = enabled
}
export function gmCatchGuaranteed(c) {
    const draft = runtimes.get(c.tables)?.current
    return !!(draft?.session.entered && draft.session.id === c.id && draft.catchGuaranteed)
}
export function isGmBattleSubmodule(module, sub) {
    return module.module_type === 3 && sub.sub_module_id === submodule
}
export function withoutGmBattleBoost(info) {
    return {
        ...info,
        modules: info.modules
            .map((module) => ({
                ...module,
                sub_modules: module.sub_modules.filter((sub) => !isGmBattleSubmodule(module, sub)),
            }))
            .filter((module) => module.sub_modules.length),
    }
}
export function gmBattleBoosted(tables, id) {
    const live = runtimes.get(tables),
        current = live?.current
    return !!(current?.session.id === id ? current.enabled : live?.owners.get(id)?.enabled)
}
export function gmBattleBoostModule(tables, state, actor, kind) {
    const enabled = gmBattleBoosted(tables, readDraftField(state.player, 'basic_info').id),
        manager = enabled && Array.isArray(state.player.group_mgrs) ? activeFormationManager(state) : undefined,
        formation = manager?.groups.find((row) => row.id === manager.cur_group),
        field = kind === 'hero' ? 'hero_id' : 'pet_id',
        selected = formation?.heros.some((slot) => String(slot[field]) === String(actor.guid)),
        value = enabled && selected ? '10000' : '0'
    // Current HeroAttrModuleType.WorldBuff=3. Extra ATK/DEF/HP (2001/3/5)
    // are unscaled additive values, outside base-percentage multiplication.
    // Explicit zero replaces the same client submodule on off/reconnect.
    return {
        module_type: 3,
        sub_modules: [
            {
                sub_module_id: submodule,
                attrs: { attrs: [2001, 2003, 2005].map((attr_id) => ({ attr_id, attr_val: value })) },
                skills: { skills: [] },
            },
        ],
    }
}
