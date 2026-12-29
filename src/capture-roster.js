import { CaptureError } from './capture-file.js'

// HeroManager keys updates by the original GUID. Resolve permanent identities
// and strip rune bonuses only after the last update of this login.
export function capturedHeroes(initial, updates) {
    const heroes = new Map(),
        battle = new Map(),
        trial = new Set()
    function merge(data) {
        for (const row of data?.heros ?? []) {
            const id = row.guid
            if (row.trail || row.type === 2) {
                if (!heroes.has(id)) trial.add(id)
                continue
            }
            if (!id || id === '0' || trial.has(id)) continue
            const previous = heroes.get(id)
            const config = row.conf_id || previous?.conf_id
            if (!config) continue
            if (previous && config !== previous.conf_id) throw new CaptureError('同一个角色实例对应多个角色配置')
            // Optional zeroes (EXP, equipment and companion IDs) have meaning.
            // Never synthesize a reset for a field absent from the recording.
            const hero = { ...previous, ...row, conf_id: config }
            if (previous && !hero.hero_lv) hero.hero_lv = previous.hero_lv
            heroes.set(id, hero)
        }
        for (const row of data?.battle_infos ?? []) battle.set(row.hero_id, row)
    }
    merge(initial)
    for (const data of updates) merge(data.heros_info)
    return { heros: [...heroes.values()], battle_infos: [...battle.values()].filter((row) => heroes.has(row.hero_id)) }
}
