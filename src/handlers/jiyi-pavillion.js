import { finishJiyiOperation, startJiyiOperation } from '../jiyi-operation.js'
import {
    activateJiyiEntity,
    claimJiyiIdle,
    finishJiyiEvent,
    finishJiyiSettlement,
    harvestJiyiExplore,
    inviteAllJiyiGuests,
    inviteJiyiGuest,
    jiyiHarvestInfo,
    jiyiIdleInfo,
    recordJiyiStory,
    requireJiyiChallenge,
    sweepJiyiExplore,
    trackJiyiDish,
    updateJiyiSlot,
    upgradeJiyiEntity,
    upgradeJiyiExplore,
} from '../jiyi-pavillion.js'
import { startEntrust } from './entrust.js'

export function registerJiyiPavillion(on) {
    const handlers = {
        Upgrade: upgradeJiyiEntity,
        Activate: activateJiyiEntity,
        SoltUpdate: updateJiyiSlot,
        StoryRecord: recordJiyiStory,
        IdleInfo: jiyiIdleInfo,
        IdleClaim: claimJiyiIdle,
        OperateState: startJiyiOperation,
        OperateFinish: finishJiyiOperation,
        SettleFinish: finishJiyiSettlement,
        DishTrack: trackJiyiDish,
        ExploreChallenge: (c, r) => startEntrust(c, requireJiyiChallenge(c, r), false, 'jiyi'),
        ExploreHarvest: harvestJiyiExplore,
        ExploreUpgrade: upgradeJiyiExplore,
        ExploreSweep: sweepJiyiExplore,
        ExploreInvite: inviteJiyiGuest,
        ExploreInviteAll: inviteAllJiyiGuests,
        ExploreEventFinish: finishJiyiEvent,
        ExploreHarvestInfo: jiyiHarvestInfo,
    }
    for (const [name, handler] of Object.entries(handlers)) on('JiyiPavillion' + name, handler)
}
