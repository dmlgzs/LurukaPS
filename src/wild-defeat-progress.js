import policy from '../configs/wild-defeat-policy.json' with { type: 'json' }
import { markAchievementSource, readDraftField } from './dirty-rows.js'
import { incrementSpecialClasses } from './capture-appearance-snapshot.js'
import { configuredEnemyGroupAppearance, enemyBasePetId, wildSlotAppearance } from './world-enemy-appearance.js'

const valid = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const enabled =
    policy.version === 1 &&
    policy.source === 'LOCAL' &&
    policy.condition === 15046 &&
    policy.comparison === 'base-and-mixed-classes'
export function wildDefeatRule(tables, tokens) {
    if (
        !enabled ||
        tokens.length !== 5 ||
        tokens[0] !== 15046 ||
        ![1, 2, 3, 4, 5].includes(tokens[1]) ||
        tokens[2] !== 0 ||
        tokens[3] !== 0 ||
        !valid(tokens[4]) ||
        !tokens[4]
    )
        return false
    const condition = tables.find('common_condition', 15046)
    return condition?.name === 'PetSpecialKill' && condition.type === 0
}
export function wildDefeatValue(tables, state, tokens) {
    if (!wildDefeatRule(tables, tokens)) return null
    const saved = readDraftField(state, 'wildDefeats')
    if (saved === undefined) return 0
    return saved?.version === 1 && valid(saved.counts?.[tokens[1]]) ? saved.counts[tokens[1]] : null
}
// Called only on an accepted live -> dead edge, before retirement mutates
// the group. Capture and scripted cleanup do not traverse this branch.
export function recordWildDefeat(c, actor) {
    if (
        !enabled ||
        c.state.sharedTeamRun ||
        actor.npc_duel ||
        BigInt(actor.uuid) >> 56n !== 3n ||
        c.tables.find('world_city', c.state.world.map_id)?.type !== 1
    )
        return
    const enemy = c.tables.find('enemy', actor.config_id),
        petId = enemyBasePetId(c.tables, enemy)
    if (!petId || !c.tables.find('pet', petId)) return
    let appearance
    if (enemy.petCategory === 30) {
        const row = c.tables.find('worldmap_' + c.state.world.map_id, actor.object_id)
        if (!row || c.tables.find('world_spawner', row.spawnerId)?.objectType !== 50) return
        appearance = configuredEnemyGroupAppearance(c.tables, row.expandId)
        if (
            appearance?.index !== actor.slot ||
            appearance.packId !== actor.pack_id ||
            appearance.enemyId !== actor.config_id
        )
            return
    } else appearance = wildSlotAppearance(c.tables, c.state, actor, petId)
    if (!appearance) return
    const old = readDraftField(c.state, 'wildDefeats') ?? { version: 1, revision: 0, counts: [0, 0, 0, 0, 0, 0] }
    if (
        old.version !== 1 ||
        !valid(old.revision) ||
        !Array.isArray(old.counts) ||
        old.counts.length !== 6 ||
        !old.counts.every(valid)
    )
        return
    const counts = [...old.counts]
    incrementSpecialClasses(counts, appearance.special)
    if (!counts.every(valid)) return
    markAchievementSource(c.state, 'wild-defeat')
    c.state.wildDefeats = { ...old, revision: (old.revision + 1) >>> 0, counts }
}
