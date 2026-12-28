import policy from '../configs/mitty-spawn-policy.json' with { type: 'json' }
import signatures from '../configs/mitty-spawn-signatures.json' with { type: 'json' }
import { observeArtifactSources } from './source-diagnostics.js'
import { countAcceptedSkillUse, readSkillUseProgress } from './accepted-skill-use.js'
import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroPublishedSkills } from './battle.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

observeArtifactSources('mitty-spawn-signatures', signatures.sources)
const caches = new WeakMap(),
    warned = new Set(),
    uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    entries = Array.isArray(signatures.entries) ? signatures.entries : [],
    candidates = new Set(entries.map((row) => row.configId))
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[mitty-spawn] ' + JSON.stringify({ reason, action: 'preserve-bullet-skip-unproven-statistic' }))
    } catch {}
}
function number64(value) {
    if (typeof value !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(value)) return null
    const n = BigInt(value)
    return n <= 0xffffffffffffffffn ? n : null
}
function nativeIndex(value, owner) {
    const n = number64(value)
    if (n === null || !uint(owner) || !owner || n >> 32n !== BigInt(owner)) return null
    const low = Number(n & 0xffffffffn)
    return low > 0 && low < 0x7fffffff ? n : null
}
function nativeBullet(value, owner) {
    const n = number64(value)
    return n !== null && n >> 56n === 16n && (n & 0xffffffffn) === BigInt(owner)
}
function model(tables) {
    if (caches.has(tables)) return caches.get(tables)
    let result = null
    try {
        if (
            policy.version !== 1 ||
            policy.origin !== 'LOCAL' ||
            policy.enabled !== true ||
            policy.officiallyVerified !== false ||
            policy.condition !== 16062 ||
            policy.conditionName !== 'MittySpawn' ||
            policy.heroId !== 108003 ||
            policy.source !== 'accepted-native-arrow-child-thunderball-birth' ||
            policy.actors !== 'active-formation-heroes-including-active-trials' ||
            policy.amount !== 'one-per-native-bullet-birth' ||
            policy.history !== 'new-accepted-births-only' ||
            signatures.format !== 1 ||
            signatures.heroId !== policy.heroId ||
            signatures.model !== 'current-arrow-child-thunderball' ||
            !entries.length ||
            tables.find('common_condition', 16062)?.name !== 'MittySpawn' ||
            tables.find('common_condition', 16062)?.type !== 0 ||
            tables.find('hero', 108003)?.isUsable !== 1
        )
            throw Error('source model')
        const byChild = new Map(),
            seen = new Set(),
            declared = new Set(String(tables.find('hero', policy.heroId).backupSkillList).split('|').map(Number))
        for (const row of entries) {
            const key = `${row.configId}:${row.parentConfigId}`
            if (
                !uint(row.configId) ||
                !row.configId ||
                !uint(row.parentConfigId) ||
                !row.parentConfigId ||
                !uint(row.skillId) ||
                !row.skillId ||
                !declared.has(row.skillId) ||
                !tables.find('skill', row.skillId) ||
                !Number.isInteger(row.parentBehaviorId) ||
                row.parentBehaviorId < -0x80000000 ||
                row.parentBehaviorId > 0x7fffffff ||
                seen.has(key)
            )
                throw Error('signature shape')
            seen.add(key)
            if (!byChild.has(row.configId)) byChild.set(row.configId, [])
            byChild.get(row.configId).push(row)
        }
        const targets = new Set()
        for (const row of tables.get('achievement'))
            for (const leaf of finishConditionLeaves(row.finishCondition))
                if (leaf.length === 2 && leaf[0] === 16062 && uint(leaf[1]) && leaf[1]) targets.add(BigInt(leaf[1]))
        result = { byChild, targets: [...targets] }
    } catch {
        diagnose('current-birth-source-unavailable')
    }
    caches.set(tables, result)
    return result
}
function progress(state) {
    const row = readSkillUseProgress(
        state,
        'mittySpawnProgress',
        (s) => ({ version: 1, ownerId: s.player.basic_info.id, counts: {}, noticeRevision: 0 }),
        diagnose,
    )
    if (
        !row ||
        row.ownerId !== state.player.basic_info.id ||
        !uint(row.ownerId) ||
        !row.ownerId ||
        !Number.isSafeInteger(row.noticeRevision) ||
        row.noticeRevision < 0 ||
        row.noticeRevision >= Number.MAX_SAFE_INTEGER
    ) {
        diagnose('invalid-committed-owner-or-notice')
        return null
    }
    return row
}
export const mittySpawnCandidate = (bullet) => candidates.has(bullet?.config_id)
export const mittySpawnRule = (tables, tokens) =>
    Array.isArray(tokens) &&
    tokens.length === 2 &&
    tokens[0] === 16062 &&
    uint(tokens[1]) &&
    tokens[1] > 0 &&
    !!model(tables)
export function mittySpawnValue(tables, state, tokens) {
    if (!mittySpawnRule(tables, tokens)) return null
    const row = progress(state)
    if (!row) return null
    const count = BigInt(row.counts[16062] ?? '0')
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}

export function mittySpawnObserver(c, unit, request) {
    let initialized = false,
        binding,
        hero,
        scope,
        published,
        before
    function initialize() {
        if (initialized) return !!hero
        initialized = true
        binding = model(c.tables)
        if (!binding || c.state.sharedTeamRun || c.state.combat?.npcDuel) return false
        const manager = activeFormationManager(c.state),
            group = manager?.groups.find((g) => g.id === manager.cur_group)
        if (!group?.heros.some((slot) => slot.hero_id === unit)) return false
        const found = [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)].filter((h) => h.guid === unit)
        if (found.length !== 1 || found[0].conf_id !== policy.heroId) return false
        before = progress(c.state)
        if (!before) return false
        scope = currentBulletSourceScope(c)
        published = new Set(heroPublishedSkills(c.tables, c.state, found[0]).map((row) => row.skill_id))
        hero = found[0]
        return true
    }
    function bullet(value) {
        if (!mittySpawnCandidate(value)) return
        try {
            if (!initialize()) return
            const battle = c.state.combat,
                verify = value.verify_info,
                parent = battle.bullets[value.creator_id],
                parentVerify = parent?.info?.verify_info,
                time = number64(verify?.op_time),
                packetTime = number64(request.op_time),
                parentTime = number64(parentVerify?.op_time),
                barrier = number64(battle.runtimeActivatedAtMs ?? '0')
            if (
                !verify ||
                !parentVerify ||
                !time ||
                !packetTime ||
                !parentTime ||
                barrier === null ||
                time > packetTime ||
                time < parentTime ||
                time < barrier ||
                !nativeBullet(value.bullet_id, c.id) ||
                !nativeBullet(value.creator_id, c.id) ||
                nativeIndex(verify.battle_index, c.id) === null ||
                nativeIndex(parentVerify.battle_index, c.id) === null ||
                nativeIndex(parentVerify.related_index, c.id) === null ||
                BigInt(parentVerify.related_index) >= BigInt(parentVerify.battle_index) ||
                BigInt(parentVerify.battle_index) >= BigInt(verify.battle_index) ||
                (verify.source_type ?? 0) !== 0 ||
                parentVerify.source_type !== 1 ||
                verify.related_index !== parentVerify.battle_index ||
                parent.unit_id !== unit ||
                parent.info.bullet_id !== value.creator_id ||
                !sameBulletSourceScope(parent.source_scope, scope) ||
                parent.info.skill_id !== value.skill_id ||
                !published.has(value.skill_id) ||
                !binding.byChild
                    .get(value.config_id)
                    ?.some(
                        (row) =>
                            row.parentConfigId === parent.info.config_id &&
                            row.skillId === value.skill_id &&
                            String(row.parentBehaviorId) === String(parentVerify.source_id),
                    )
            ) {
                diagnose('unproven-current-arrow-parent')
                return
            }
            // Bullet births use the same native CreateBattleIndex allocator as
            // starts. The per-birth time is distinct from this packet's flush time.
            countAcceptedSkillUse(c, {
                field: 'mittySpawnProgress',
                actor: hero.guid,
                slot: 16062,
                request: { op_time: verify.op_time, verify_info: verify },
                readProgress: () => progress(c.state),
                diagnose,
            })
        } catch {
            diagnose('current-birth-provenance-unavailable')
        }
    }
    function finish() {
        if (!before) return false
        const next = c.state.mittySpawnProgress
        if (!next) return false
        const previous = BigInt(before.counts[16062] ?? '0'),
            current = BigInt(next.counts[16062] ?? '0')
        if (current <= previous) return false
        if (binding.targets.some((target) => previous < target && current >= target))
            c.state.mittySpawnProgress = { ...next, noticeRevision: before.noticeRevision + 1 }
        return binding.targets.some((target) => previous < target)
    }
    return { bullet, finish }
}
