import { recordBattlePassProgress, prepareBattlePassTaskPeriods } from '../battle-pass-tasks.js'
import { gachaPoolDetail } from '../gacha-detail.js'
import { GachaCatalog, selfChooseClaimed, selfChooseEarned } from '../gacha.js'
import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { rewardSource } from '../reward-source.js'
import { displayRewards } from '../reward-display.js'
import { gachaTables } from '../gacha-tables.js'
import { gachaHistoryPage } from '../gacha-history.js'
import { GachaDrawEngine } from '../gacha-draw.js'
import { syncPlayer } from './common.js'
import { syncBattle } from '../battle.js'
import { grantGachaAcquisition, selfChoiceProgress } from '../gacha-acquisition.js'
import defaultPolicy from '../../configs/gacha-local-policy.json' with { type: 'json' }

// A single claim can leave several earned choices available. Publish the
// sequence only after the transaction and packet encoding have succeeded.
function choiceReceipt(c, poolId, picks, limit) {
    if (!c.requestSequence || !c.stageProjection) return null
    const key = 'gacha.self-choice'
    const previous = c.readProjection(key)
    const signature = poolId + ':' + [...picks].sort((a, b) => a - b).join(',')
    if (previous?.has(c.requestSequence)) {
        ensure(previous.get(c.requestSequence) === signature, 'Self-choice request identity changed')
        return true
    }
    ensure(Number.isSafeInteger(limit) && limit > 0, 'Invalid gacha receipt limit', ErrorCode.GameConfig)
    const next = new Map(previous)
    next.set(c.requestSequence, signature)
    if (next.size > limit) next.delete(next.keys().next().value)
    c.stageProjection(key, next)
    return false
}

export function registerGacha(on, tables, options = {}) {
    tables = gachaTables(tables)
    // Common-time queries load only catalog metadata; candidate rules compile
    // when an actual draw is requested.
    let catalog
    const data = () => (catalog ??= new GachaCatalog(tables))
    let engine
    const snapshot = (state) => {
        engine ??= new GachaDrawEngine(data(), tables, options.policy)
        return { gacha_pools: engine.view(state) }
    }
    on('GachaDraw', (c, r) => {
        // Recover pre-patch history before this request appends new rows. The
        // current draw is then counted by the committed-event path exactly once.
        prepareBattlePassTaskPeriods(c.tables, c.state, c.now)
        engine ??= new GachaDrawEngine(data(), tables, options.policy)
        const result = engine.draw(c, r)
        if (!result.replay) {
            recordBattlePassProgress(c.tables, c.state, 15006, r.draw_count, c.now)
            // Current GachaNum tasks use wildcard selectors and season-scoped
            // progress. Count committed results, not requests or owned heroes.
            recordBattlePassProgress(c.tables, c.state, 15005, result.reply.gacha_results.length, c.now)
        }
        if (result.newHero || result.replay)
            syncPlayer(
                { ...c, push: c.pushBefore },
                {
                    heros_info: c.state.player.heros_info,
                    ...(result.replay
                        ? { sbag_infos: c.state.player.sbag_infos, soulessence_infos: c.state.player.soulessence_infos }
                        : {}),
                },
            )
        if (result.newHero) syncBattle({ ...c, push: c.pushBefore })
        return result.reply
    })
    on('GachaGetNewPlayerHero', (c, r) => {
        const config = data().configuration(r.pool_id)
        ensure(
            Number.isSafeInteger(config.selfChoose) && config.selfChoose >= 0 && config.selfChoose <= 0xffffffff,
            'Invalid gacha self-choice threshold',
            ErrorCode.GameConfig,
        )
        ensure(config.selfChoose > 0, 'This pool has no new-player self-choice reward', ErrorCode.FunctionClosed)
        // Current PageGachaChoose.SetData reads hero_SSR, independently of
        // the soul aiming list selfChooseuplist.
        const row = tables.get('gacha_pool').find((row) => row.gachaId === config.gachaId)
        const allowed = parseRewards(row?.hero_SSR)
        ensure(
            allowed.length &&
                allowed.every(
                    (item) =>
                        item.itemtype === 1 && item.itemnum === 1 && tables.find('hero', item.itemid)?.isUsable === 1,
                ),
            'Gacha self-choice candidate configuration unavailable',
            ErrorCode.GameConfig,
        )
        // 客户端一次可提交多个选择（item_id_repeated，可任意组合、可重复）。
        // 没有数组时退回单个 item_id，兼容旧请求。
        const picks = r.item_id_repeated?.length ? r.item_id_repeated : r.item_id ? [r.item_id] : []
        ensure(picks.length > 0, 'No hero selected for gacha self-choice')
        const chosen = picks.map((id) => allowed.find((item) => item.itemid === id))
        ensure(chosen.every(Boolean), 'Hero is not offered by this gacha self-choice pool')
        const current = data().snapshot(c.state, config.gachaId)
        if (choiceReceipt(c, config.gachaId, picks, options.policy?.receipt_limit ?? defaultPolicy.receipt_limit))
            return { rewards: { rewards: [] }, gachaPool: current.gacha_pool }
        const entry = data().state(c.state, config),
            pool = entry.gacha_pool
        ensure(
            entry.self_choose_item_id === undefined ||
                (Number.isInteger(entry.self_choose_item_id) &&
                    entry.self_choose_item_id > 0 &&
                    entry.self_choose_item_id <= 0xffffffff),
            'Invalid saved gacha self-choice receipt',
            ErrorCode.GameConfig,
        )
        ensure(
            entry.self_choose_item_ids === undefined ||
                (Array.isArray(entry.self_choose_item_ids) &&
                    entry.self_choose_item_ids.every((id) => Number.isInteger(id) && id > 0 && id <= 0xffffffff)),
            'Invalid saved gacha self-choice receipt',
            ErrorCode.GameConfig,
        )
        // 首次累计 selfChoose 抽可领 1 次，之后每 selfChooseLoop 抽再可领 1 次。
        const claimed = selfChooseClaimed(pool),
            available = selfChooseEarned(pool.pool_draw_count, config) - claimed
        const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join()
        if (available <= 0) {
            ensure(claimed > 0, 'Gacha self-choice threshold not reached')
            // 没有新的额度：重复提交最近一批所选英雄视为幂等，其余拒绝。
            // 旧存档只记录了最后一个英雄 self_choose_item_id。
            const last =
                entry.self_choose_item_ids ??
                (entry.self_choose_item_id === undefined ? undefined : [entry.self_choose_item_id])
            ensure(last === undefined || sameSet(last, picks), 'Self-choice reward already claimed with another hero')
            return { rewards: { rewards: [] }, gachaPool: data().snapshot(c.state, config.gachaId).gacha_pool }
        }
        ensure(picks.length <= available, 'Gacha self-choice selection exceeds available claims')
        let newHero = false
        const delivered = []
        const choice = selfChoiceProgress(tables, c.state, c.now)
        for (const item of chosen) {
            const acquisition = grantGachaAcquisition(tables, c.state, item, { choice })
            newHero ||= acquisition.newHero
            // 与十连一致：每次获得单独处理，重复英雄转换出的碎片逐次保留，不合并。
            delivered.push(...acquisition.delivered)
        }
        pool.received_self_choose = true
        pool.received_self_choose_count = claimed + picks.length
        entry.self_choose_item_id = picks.at(-1)
        entry.self_choose_item_ids = [...picks]
        if (newHero) {
            syncPlayer({ ...c, push: c.pushBefore }, { heros_info: c.state.player.heros_info })
            syncBattle({ ...c, push: c.pushBefore })
        }
        return {
            rewards: { rewards: displayRewards(tables, delivered), src: rewardSource(tables, 'gachaSelfChooseReward') },
            gachaPool: data().snapshot(c.state, config.gachaId).gacha_pool,
        }
    })
    on('GachaHistory', (c, r) => {
        c.pushBefore('CSProtoGachaHistoryNtf', gachaHistoryPage(data(), c.state, r, c.historySource))
        return {}
    })
    on('GachaAimTarget', (c, r) => {
        const config = data().configuration(r.pool_id)
        const allowed = parseRewards(config.selfChooseuplist)
        ensure(allowed.length, 'This gacha pool does not offer an aimed target', ErrorCode.FunctionClosed)
        ensure(
            allowed.every((row) => [1, 9].includes(row.itemtype) && row.itemnum === 1),
            'Invalid gacha target list',
            ErrorCode.GameConfig,
        )
        ensure(
            allowed.every((row) => tables.find(row.itemtype === 1 ? 'hero' : 'soulessence', row.itemid)),
            'Gacha target references an unavailable item',
            ErrorCode.GameConfig,
        )
        ensure(
            !r.item_id || allowed.some((row) => row.itemid === r.item_id),
            'Gacha target is not offered by this pool',
        )
        data().snapshot(c.state, config.gachaId)
        const pool = data().state(c.state, config).gacha_pool
        // Setting a target is not drawing, claiming or spending a resource.
        // No table field specifies a reset of the ordinary pity counters here.
        pool.aimed_item_ids = r.item_id ? [r.item_id] : []
        return { gacha_pool: data().snapshot(c.state, config.gachaId).gacha_pool }
    })
    const claimCumulative = (c, id, spec) => {
        const catalog = data(),
            config = catalog.configuration(id),
            group = config[spec.group]
        ensure(group, 'Gacha reward feature is not enabled for this pool', ErrorCode.FunctionClosed)
        const rows = tables
            .get(spec.table)
            .filter((row) => row[spec.groupKey] === group)
            .sort((a, b) => a[spec.order] - b[spec.order])
        ensure(
            rows.length &&
                rows.every(
                    (row) =>
                        Number.isInteger(row[spec.order]) &&
                        row[spec.order] > 0 &&
                        Number.isInteger(row[spec.threshold]) &&
                        row[spec.threshold] > 0,
                ) &&
                new Set(rows.map((row) => row[spec.order])).size === rows.length &&
                rows.every((row, index) => !index || row[spec.threshold] >= rows[index - 1][spec.threshold]),
            'Invalid cumulative gacha rewards configuration',
            ErrorCode.GameConfig,
        )
        catalog.snapshot(c.state, id)
        const entry = catalog.state(c.state, config),
            pool = entry.gacha_pool
        const fresh = rows.filter(
            (row) => row[spec.order] > pool[spec.receipt] && row[spec.threshold] <= pool[spec.progress],
        )
        const rewards = grantRewards(
            tables,
            c.state,
            fresh.flatMap((row) => parseRewards(row.reward)),
        )
        if (fresh.length) pool[spec.receipt] = fresh.at(-1)[spec.order]
        return {
            rewards: {
                rewards: displayRewards(tables, rewards),
                ...(rewards.length ? { src: rewardSource(tables, spec.source) } : {}),
            },
            gachaPool: catalog.snapshot(c.state, id).gacha_pool,
        }
    }
    on('GachaStep', (c, r) =>
        claimCumulative(c, r.u32, {
            group: 'stepId',
            table: 'gacha_step',
            groupKey: 'stepId',
            order: 'stepStage',
            threshold: 'stepCount',
            receipt: 'received_stage_count',
            progress: 'pool_draw_count',
            source: 'gachaStageReward',
        }),
    )
    on('GachaUp', (c, r) =>
        claimCumulative(c, r.u32, {
            group: 'upReward',
            table: 'gacha_up_reward',
            groupKey: 'upRewardId',
            order: 'upCount',
            threshold: 'upCount',
            receipt: 'received_up_count',
            progress: 'draw_up_hero_count',
            source: 'gachaUpReward',
        }),
    )
    // Login and explicit refresh initialize the same client cache. Progress
    // data is not permission to draw in a closed banner.
    on('GachaData', (c) => snapshot(c.state))
    return {
        snapshot,
        engine: () => (engine ??= new GachaDrawEngine(data(), tables, options.policy)),
        detail: (poolId, images = {}) => {
            engine ??= new GachaDrawEngine(data(), tables, options.policy)
            return gachaPoolDetail(data(), engine, tables, poolId, images)
        },
        // Every pool with its window in force and its default one.
        openings: () => {
            engine ??= new GachaDrawEngine(data(), tables, options.policy)
            return [...data().pools.values()].map((config) => ({
                id: config.gachaId,
                name: config.gachaName,
                permanent: engine.permanent(config),
                window: engine.window(config),
                defaults: engine.defaultWindow(config),
            }))
        },
        commonTimes: () => {
            engine ??= new GachaDrawEngine(data(), tables, options.policy)
            return engine.commonTimes()
        },
    }
}
