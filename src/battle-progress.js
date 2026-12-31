import { crisisRevision } from './crisis-dungeons.js'
import { notifyBattleJourney } from './journey.js'
import { takeHeroFavorLevelChange } from './hero-change-sources.js'
import {
    notifyConditionAchievements,
    notifyWorldBossAchievements,
    notifyCrisisAchievements,
    notifyNpcWeatherAchievements,
    notifyCultRankAchievements,
} from './achievements.js'

// Keep the notification order. Settlement and delivery share these same
// counters; reading ordinary player state must never open the battle ledgers.
const notices = [
    ['heroDefeatProgress', 'hero-defeat', 'revision'],
    ['wildDefeats', 'wild-defeat', 'revision'],
    ['petDefeatProgress', 'pet-defeat', 'revision'],
    ['bossBreakKillProgress', 'boss-break-kill', 'revision'],
    ['bossLowHpProgress', 'boss-low-hp', 'revision'],
    ['heroSkillKillProgress', 'hero-skill-kill', 'revision'],
    ['overlimitDamageProgress', 'overlimit-damage'],
    ['playerDamageProgress', 'player-damage-total'],
    ['characterSummonDamageProgress', 'character-summon-damage'],
    ['lumiDamageProgress', 'lumi-damage'],
    ['xiangziSummonDamageProgress', 'xiangzi-summon-damage'],
    ['characterHealProgress', 'character-heal'],
    ['teraraHealProgress', 'terara-heal'],
    ['xiaoyuBuffProgress', 'xiaoyu-buff'],
    ['nonoBreakProgress', 'nono-break'],
    ['abbyBreakProgress', 'abby-break'],
    ['bossRageProgress', 'boss-rage'],
    ['pengpengHitProgress', 'pengpeng-hit'],
    ['youyouHeavyHitProgress', 'youyou-heavy-hit'],
    ['starbornCopyProgress', 'starborn-copy'],
    ['metsaPickupProgress', 'metsa-pickup'],
    ['faridahPursuitProgress', 'faridah-pursuit'],
    ['lilyGuardProgress', 'lily-guard'],
    ['mapleSecondStageProgress', 'maple-second-stage'],
    ['playerDamagePeakProgress', 'player-damage-peak'],
].map(([field, source, key = 'noticeRevision']) => ({ field, source, key }))

export function battleNoticeChanged(state, base) {
    for (const { field, key } of notices) if ((state[field]?.[key] ?? 0) !== (base[field]?.[key] ?? 0)) return true
    return false
}
export function battleProgress(s) {
    return {
        revisions: notices.map(({ field, key }) => s[field]?.[key] ?? 0),
        weekly: s.weeklyDungeonRecords,
        material: s.materialClearRevision,
        entrust: s.mainEntrustClearRevision,
        kills: s.worldBossKillProgress?.revision ?? 0,
        noDamage: s.worldBossNoDamageProgress?.revision ?? 0,
        crisis: crisisRevision(s),
        weather: s.npcDuelWeatherProgress?.revision ?? 0,
        rank: s.cultRankRevision ?? 0,
    }
}
export function publishBattleProgress(game, c, before) {
    const s = c.state
    let packets, weekly
    function output() {
        const push = (name, value) => (packets ??= []).push(game.packet(name, value))
        return { ...c, push, pushBefore: push }
    }
    // Evaluate weekly claims first, but retain the original wire order.
    if (s.weeklyDungeonRecords !== before.weekly) {
        notifyConditionAchievements(output(), 'weekly-clears')
        weekly = packets
        packets = undefined
    }
    for (let i = 0; i < notices.length; i++) {
        const { field, key, source } = notices[i]
        if ((s[field]?.[key] ?? 0) !== before.revisions[i]) notifyConditionAchievements(output(), source)
    }
    if (weekly) (packets ??= []).push(...weekly)
    const favorChanged = takeHeroFavorLevelChange(s)
    const bossChanged =
        (s.worldBossKillProgress?.revision ?? 0) !== before.kills ||
        (s.worldBossNoDamageProgress?.revision ?? 0) !== before.noDamage
    const crisisChanged = crisisRevision(s) !== before.crisis
    // Only successful settlements advance these revisions. Neither an
    // enemy hit nor claiming the box should evaluate a dungeon target.
    const materialChanged = s.materialClearRevision !== before.material
    const entrustChanged = s.mainEntrustClearRevision !== before.entrust
    const abyssChanged = !!c.abyssLevelImproved
    if (
        c.battleHeroLevelChanged ||
        favorChanged ||
        bossChanged ||
        crisisChanged ||
        materialChanged ||
        entrustChanged ||
        abyssChanged
    )
        notifyBattleJourney(output(), {
            favorChanged,
            bossChanged,
            crisisChanged,
            materialChanged,
            entrustChanged,
            abyssChanged,
        })
    if (materialChanged) notifyConditionAchievements(output(), 'material-clears')
    if (entrustChanged) notifyConditionAchievements(output(), 'entrust-stars')
    if (bossChanged) notifyWorldBossAchievements(output())
    if (favorChanged) notifyConditionAchievements(output(), 'hero-favor')
    if (crisisChanged) notifyCrisisAchievements(output())
    if ((s.npcDuelWeatherProgress?.revision ?? 0) !== before.weather) notifyNpcWeatherAchievements(output())
    if ((s.cultRankRevision ?? 0) !== before.rank) notifyCultRankAchievements(output())
    return packets
}
