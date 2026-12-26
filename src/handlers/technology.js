import { ErrorCode } from '../error-codes.js'
import { spendTechnologyPoints } from '../technology-points.js'
import { ensureHome } from '../home.js'
import { homeCondition } from '../home-grid.js'
import { technologyState, technologyParents, technologyType, requestedTechnology } from '../technology.js'
import { ensure } from './common.js'
import { affectsMountSpeed } from '../mount-speed.js'
import { publishMountSpeed } from '../battle.js'
import { findActor } from '../roster-index.js'
import { petView } from '../roster-draft.js'
export function registerTechnology(on, tables) {
    on('HomeTechnologyFirstOpen', (c, r) => {
        ensureHome(tables, c.state)
        const { tree } = requestedTechnology(tables, r)
        const tech = technologyState(tables, c.state)
        const record = tech.levels[tree.id]
        ensure(record?.level > 0, 'Technology is not unlocked', ErrorCode.HomeTechnologyLevelUnlock)
        if (record.isOpened !== true) {
            record.isOpened = true
            c.openedTechnologyId = tree.id
            c.state.homeRevision = (c.state.homeRevision || 0) + 1
        }
        return {}
    })
    on('HomeTechnologyTypeInfo', (c, r) => {
        ensureHome(tables, c.state)
        return { info: technologyType(tables, c.state, r.type) }
    })
    on('HomeTechnologyLevelUp', (c, r) => {
        ensureHome(tables, c.state)
        const { tree, maxSubLevel, upgrades } = requestedTechnology(tables, r)
        const tech = technologyState(tables, c.state)
        const level = tech.levels[tree.id]?.level || 0
        ensure(maxSubLevel > 0, 'Missing technology level configuration', ErrorCode.HomeTechnologyConfNone)
        ensure(
            Number.isSafeInteger(level) && level >= 0 && level <= maxSubLevel,
            'Invalid saved technology level',
            ErrorCode.GameConfig,
        )
        if (tree.isAutoUnlock === 1) {
            ensure(level > 0, 'Technology level requirement not met', ErrorCode.HomeTechnologyCondLimit)
            // Older local clients requested a level-up for an automatic node.
            // Acknowledge its existing level without charging or upgrading it.
            tech.levels[tree.id].isOpened = true
            c.state.homeRevision = (c.state.homeRevision || 0) + 1
            return { errorCode: 0 }
        }
        ensure(level < maxSubLevel, 'Technology is at maximum level', ErrorCode.HomeTechnologyLevelMax)
        const row = upgrades[level + 1]
        ensure(row, 'Missing next technology level', ErrorCode.HomeTechnologyConfNone)
        ensure(technologyParents(tree, tech), 'Prerequisite technology missing', ErrorCode.HomeTechnologyCondLimit)
        ensure(
            homeCondition(row.unlockCondi1, c.state),
            'Technology level requirement not met',
            ErrorCode.HomeTechnologyCondLimit,
        )
        ensure(Number.isInteger(row.point) && row.point >= 0, 'Invalid technology cost', ErrorCode.GameConfig)
        spendTechnologyPoints(tables, c.state, row.point)
        tech.levels[tree.id] = { level: level + 1, lastTime: c.now }
        if (c.state.world.status === 1 && affectsMountSpeed(row))
            publishMountSpeed(c, findActor(petView(c.state), c.state.world.mount))
        c.state.homeRevision = (c.state.homeRevision || 0) + 1
        return { errorCode: 0 }
    })
}
