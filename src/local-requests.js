// Durable requests that work on a private copy of the accepted state. Fields
// are copied when they are first touched, so claiming one reward no longer
// decodes and compares the whole save. The reply still waits for the commit.
//
// Handlers named here must not write to values from readDraftField() and its
// kind; those still belong to the accepted state.
export const localRequests = new Set(
    [
        // Shops, malls and other purchases
        'ShopBuyItems PlayerMallBuyDiamondGoods PlayerMallBuyPayGoods MallExchangeDiamond MallGetNovicePackReward',
        'MonthlyCardReward BuyStamina BattlePassBuyLevel ActivityGrowUpShopBuyReq ExchangeItem ExchangeGiftCode',
        // Items
        'UseItem BatchUseItem',
        // Mail
        'MailClaim StartMailClaimAll PamiMailReward',
        // Achievements, daily activity, battle pass, journey and events
        'AchievementReward GetAchievementPointReward GetActiveReward GetActiveValueReward',
        'BattlePassGetLevelReward BattlePassGetAllLevelReward BattlePassGetTaskReward BattlePassGetAllTaskReward',
        'JourneyReceivePointReward JourneyReceiveSpecialReward GetNDayReward RepeatEventGetTaskReward',
        'ActivityReward ActivityFollowReward ShareFirstReward KiboTourReward',
        // Heroes, pets and the world
        'HeroRankReward GotFavorReward HomeHeroStoryReward PetHandbookRewardGet KiboDuelGetAreaReward',
        'AbyssGetPassReward AbyssGetStarReward EntrustStarReward PlayableScoreReward',
        'WorldMapExploreReward WorldEcologyGetReward',
        // Home
        'CollectGetReward GetAllBuildReward GetAutoWorkCropReward CSExchangeOrderBoard',
        'RanchGetStoreReward RanchPetAutoGetReward RanchPlayerGetReward',
    ]
        .join(' ')
        .split(' ')
        .map((name) => 'CSProto' + name),
)
