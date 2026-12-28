import { WorldObjectCatalog } from './world-objects.js'
import { grantRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'
import { displayRewards } from './reward-display.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { grantRebornDoorLevelRewards } from './reborn-door-level-rewards.js'

const catalogues = new WeakMap(),
    KILL_REWARD_REASON = 0,
    CAPTURE_REWARD_REASON = 1

// The current room packs use ordinary material drops. Keep the existing drop
// parser's grouping, random source and recursion limits; never infer a new
// difficulty multiplier or spend/claim request from the big-map preview.
export function grantWorldEnemyLoot(c, uid, actor, generation) {
    const pack = c.tables.find('enemy_pack', actor.pack_id)
    ensure(pack, 'Reborn kill pack is missing', ErrorCode.NoEnemyConf)
    ensure(pack.worldDifDrop === 0, 'Reborn difficulty drop selection is not implemented', ErrorCode.FunctionClosed)
    ensure(
        typeof pack.dropId === 'string' && /^(\d+(\|\d+)*)?$/.test(pack.dropId),
        'Malformed reborn kill drops',
        ErrorCode.GameConfig,
    )
    const dropIds = pack.dropId ? pack.dropId.split('|').map(Number) : []
    ensure(
        dropIds.length <= 64 && dropIds.every((id) => Number.isSafeInteger(id) && id > 0),
        'Invalid reborn kill drop list',
        ErrorCode.GameConfig,
    )
    if (!catalogues.has(c.tables)) catalogues.set(c.tables, new WorldObjectCatalog(c.tables))
    const catalogue = catalogues.get(c.tables),
        budget = { count: 0 },
        rolled = dropIds.flatMap((id) => catalogue.drops(id, c.randomInt, budget))
    // This is a supported payload-model boundary, not a client-version gate.
    // Other asset kinds need their own combat transaction copy-on-write and
    // recipient context before this candidate may deliver them safely.
    ensure(
        rolled.every((item) => item.itemtype === 3),
        'Reborn kill reward asset model is not implemented',
        ErrorCode.FunctionClosed,
    )
    const rewards = grantRewards(c.tables, c.state, rolled),
        levelRewards = grantRebornDoorLevelRewards(c, pack, actor.level, catalogue)
    return {
        uid,
        packId: actor.pack_id,
        generation,
        dropIds,
        rewards,
        time: c.now,
        ...(levelRewards ? { levelRewards } : {}),
    }
}
export function grantRebornDoorKillRewards(c, uid, actor, generation) {
    const receipt = grantWorldEnemyLoot(c, uid, actor, generation)
    const { rewards, levelRewards } = receipt
    const source =
        rewards.length || levelRewards?.granted.length ? rewardSource(c.tables, 'rebornEnemyKill') : undefined
    return {
        receipt,
        packet: {
            obj_id: uid,
            reason: KILL_REWARD_REASON,
            rewards: { rewards: displayRewards(c.tables, rewards), ...(source ? { src: source } : {}) },
            ...(levelRewards?.granted.length
                ? {
                      element_rewards: {
                          rewards: displayRewards(c.tables, levelRewards.granted),
                          ...(source ? { src: source } : {}),
                      },
                  }
                : {}),
        },
    }
}

export function grantRebornDoorCaptureRewards(c, uid, actor, generation) {
    const pack = c.tables.find('enemy_pack', actor.pack_id)
    ensure(pack, 'Reborn catch pack is missing', ErrorCode.NoEnemyConf)
    if (!catalogues.has(c.tables)) catalogues.set(c.tables, new WorldObjectCatalog(c.tables))
    const levelRewards = grantRebornDoorLevelRewards(c, pack, actor.level, catalogues.get(c.tables)),
        source = levelRewards?.granted.length ? rewardSource(c.tables, 'rebornEnemyKill') : undefined
    return {
        receipt: {
            uid,
            packId: actor.pack_id,
            generation,
            dropIds: [],
            rewards: [],
            time: c.now,
            ...(levelRewards ? { levelRewards } : {}),
        },
        packet: levelRewards?.granted.length
            ? {
                  obj_id: uid,
                  reason: CAPTURE_REWARD_REASON,
                  rewards: { rewards: [] },
                  element_rewards: {
                      rewards: displayRewards(c.tables, levelRewards.granted),
                      ...(source ? { src: source } : {}),
                  },
              }
            : undefined,
    }
}
