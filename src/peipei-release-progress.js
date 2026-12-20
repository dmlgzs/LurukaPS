import policy from '../configs/peipei-release-policy.json' with { type: 'json' }
import { countAcceptedSkillUse, readSkillUseProgress } from './accepted-skill-use.js'
import { activeFormationManager } from './trial-actors.js'
import { heroBattleConfig } from './battle.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'
import { arenaElementMetadata } from './npc-kibo-elements.js'
import { findEffect } from './damage-journal.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

const models = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[peipei-release] ' + JSON.stringify({ reason, action: 'preserve-cast-skip-unproven-statistic' }))
    } catch {}
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    let result = null
    try {
        const metadata = arenaElementMetadata(policy.buffId),
            hero = tables.find('hero', policy.heroId),
            levels = tables.get('skill_level').filter((row) => row.skillId === policy.skillId)
        if (
            policy.version !== 1 ||
            policy.origin !== 'LOCAL' ||
            policy.enabled !== true ||
            policy.officiallyVerified !== false ||
            policy.condition !== 16069 ||
            policy.conditionName !== 'PeipeiUseSkill' ||
            policy.heroId !== 101008 ||
            policy.skillId !== 10100843 ||
            policy.chargingSkillId !== 10100842 ||
            policy.buffId !== 101008038 ||
            policy.buffSkillId !== 10100812 ||
            policy.source !== 'accepted-charged-release-with-current-active-self-buff' ||
            policy.actors !== 'active-formation-heroes-including-active-trials' ||
            policy.amount !== 'one-per-accepted-native-release' ||
            policy.presence !== 'reported-active-receiver-positive-layers-not-incoming-combine' ||
            policy.history !== 'new-accepted-starts-only' ||
            tables.find('common_condition', policy.condition)?.name !== policy.conditionName ||
            tables.find('common_condition', policy.condition)?.type !== 0 ||
            hero?.isUsable !== 1 ||
            tables.find('skill', policy.skillId)?.parentSkill !== hero.attackSkill ||
            arenaSkillLogic(tables, policy.skillId)?.skillTag !== '2' ||
            !levels.length ||
            levels.some((row) => row.subSkillId !== policy.skillId) ||
            metadata.status !== 'resolved' ||
            metadata.type !== 'ConfigTBuffElementParams' ||
            metadata.snapshot !== false ||
            tables
                .get('skill_entry')
                .some(
                    (row) =>
                        (row.skillId === policy.skillId || row.skillEntryId === policy.skillId) && row.subSkillId !== 0,
                )
        )
            throw Error('current release model')
        const targets = new Set()
        for (const row of tables.get('achievement'))
            for (const tokens of finishConditionLeaves(row.finishCondition))
                if (tokens.length === 2 && tokens[0] === policy.condition && uint(tokens[1]) && tokens[1] > 0)
                    targets.add(BigInt(tokens[1]))
        result = { targets }
    } catch {
        diagnose('current-release-model-unavailable')
    }
    models.set(tables, result)
    return result
}
function progress(state) {
    const row = readSkillUseProgress(
        state,
        'peipeiReleaseProgress',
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
        row.noticeRevision === Number.MAX_SAFE_INTEGER
    ) {
        diagnose('invalid-committed-owner-or-revision')
        return null
    }
    return row
}
export function peipeiReleaseRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === policy.condition &&
        uint(tokens[1]) &&
        tokens[1] > 0 &&
        !!model(tables)
    )
}
export function peipeiReleaseValue(tables, state, tokens) {
    if (!peipeiReleaseRule(tables, tokens)) return null
    const row = progress(state)
    if (!row) return null
    const n = BigInt(row.counts[policy.condition] ?? '0')
    return Number(n > 0xffffffffn ? 0xffffffffn : n)
}
export function recordPeipeiRelease(c, hero, request) {
    if (
        hero?.conf_id !== policy.heroId ||
        request.skill?.skill_id !== policy.skillId ||
        c.state.sharedTeamRun ||
        c.state.combat?.npcDuel
    )
        return false
    try {
        const source = model(c.tables),
            definition = heroBattleConfig(c.tables, hero) ?? c.tables.find('hero', hero.conf_id),
            manager = activeFormationManager(c.state),
            group = manager?.groups.find((row) => row.id === manager.cur_group),
            index = request.skill.index ?? 0
        // This accepted release is a published backup control, not an equipped
        // input slot. Do not broaden the ordinary equipped-start evidence.
        if (
            !source ||
            !group?.heros.some((row) => row.hero_id === hero.guid) ||
            !uint(index) ||
            index > 3 ||
            !String(definition?.backupSkillList ?? '')
                .split('|')
                .map(Number)
                .includes(policy.skillId)
        )
            return false
        const battle = c.state.combat,
            time = request.op_time
        if (
            battle?.map_id !== c.state.world.map_id ||
            typeof time !== 'string' ||
            !/^[1-9]\d{0,19}$/.test(time) ||
            BigInt(time) < BigInt(battle.runtimeActivatedAtMs ?? '0')
        )
            return false
        const qualified = !!findEffect(battle, (row) => {
            const buff = row?.buff
            return (
                row?.op !== 7 &&
                row?.tar_id === hero.guid &&
                buff?.cfg_id === policy.buffId &&
                uint(buff.layer ?? 1) &&
                (buff.layer ?? 1) > 0 &&
                buff.attacker_id === hero.guid &&
                buff.executor_id === hero.guid &&
                buff.source_id === hero.guid &&
                buff.creator_id === hero.guid &&
                buff.from_params === policy.buffSkillId
            )
        })
        const before = progress(c.state)
        if (
            !before ||
            !countAcceptedSkillUse(c, {
                field: 'peipeiReleaseProgress',
                actor: hero.guid,
                request,
                slot: policy.condition,
                readProgress: () => before,
                diagnose,
                increment: qualified,
            })
        )
            return false
        const next = c.state.peipeiReleaseProgress,
            previous = BigInt(before.counts[policy.condition] ?? '0'),
            current = BigInt(next.counts[policy.condition]),
            unfinished = [...source.targets].some((target) => previous < target),
            crossed = [...source.targets].some((target) => previous < target && current >= target)
        if (crossed) c.state.peipeiReleaseProgress = { ...next, noticeRevision: before.noticeRevision + 1 }
        return unfinished
    } catch {
        diagnose('accepted-release-unavailable')
        return false
    }
}
