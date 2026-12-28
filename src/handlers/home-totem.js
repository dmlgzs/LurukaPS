import { ErrorCode } from '../error-codes.js'
import { ensure, syncPlayer } from './common.js'
import { homeTotemLevel } from '../home-totem.js'
import { parseRewards } from '../rewards.js'
import { spend, spendCurrency } from '../inventory.js'
import { syncBattle } from '../battle.js'

export function registerHomeTotem(on, tables) {
    on('HomeBuildTotemUpgrade', (c, request) => {
        const builds = c.state.home?.builds?.filter((build) => build.guid === request.guid) ?? []
        ensure(builds.length > 0, 'Home totem instance is not owned', ErrorCode.HomeBuildGuidInvild)
        ensure(builds.length === 1, 'Home totem instance is ambiguous', ErrorCode.GameConfig)
        const build = builds[0],
            { current, next } = homeTotemLevel(tables, build)
        ensure(
            build.status === 1 && build.locate,
            'Home totem is not placed and ready',
            ErrorCode.HomeBuildInvalidStatus,
        )
        ensure(next, 'Home totem has reached its maximum level', ErrorCode.HomeBuildStatusLimit)
        // HandleUpgrade06016d00 charges CURRENT material, not next.material.
        const costs = parseRewards(current.material),
            bag = new Map()
        ensure(
            costs.length > 0 && costs.every((cost) => [3, 10].includes(cost.itemtype)),
            'Unsupported home totem upgrade material',
            ErrorCode.GameConfig,
        )
        for (const cost of costs) {
            if (cost.itemtype === 3) bag.set(cost.itemid, (bag.get(cost.itemid) ?? 0) + cost.itemnum)
            else {
                ensure(tables.find('currency', cost.itemid), 'Home totem currency is unavailable', ErrorCode.GameConfig)
                spendCurrency(c.state, cost.itemid, cost.itemnum)
            }
        }
        if (bag.size) spend(c.state, bag, 0, c.now)
        build.build_level = next.lv
        c.state.homeRevision = (c.state.homeRevision ?? 0) + 1
        syncPlayer(
            { ...c, push: c.pushBefore },
            {
                basic_info: c.state.player.basic_info,
                attr_infos: c.state.player.attr_infos,
                sbag_infos: c.state.player.sbag_infos,
            },
        )
        c.pushBefore('CSProtoHomeSync', { home_builds: [build] })
        syncBattle({ ...c, push: c.pushBefore, tables })
        return {}
    })
}
