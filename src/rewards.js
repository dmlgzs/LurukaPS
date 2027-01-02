import { isPermanentHero } from './permanent-heroes.js'
import { markAchievementSource } from './dirty-rows.js'
import { recordBattlePassAcquisition } from './battle-pass-tasks.js'
import { starterEchoReward } from './starter-pet-choice.js'
import { ErrorCode } from './error-codes.js'
import { creditTechnologyPoints, reconcileTechnologyPoints } from './technology-points.js'
import { grantReputation } from './reputation.js'
import { staminaItemDeadline } from './stamina-item-lifetime.js'
import { grantHomeExperience } from './home-experience.js'
import { grantDuelAreaExperience, grantDuelPetExperience } from './kibo-duel-progress.js'
import { recordResourceAcquisition } from './item-acquisition.js'
import { recordCreditedHomeCurrency } from './home-currency-acquisition.js'
import { createPets, createCustomizedPets } from './pets.js'
import { ensureHome, addHomeBuildings, refreshAutoCropShortcut } from './home.js'
import { ensureHomeDormitories, grantDormStyle } from './home-dorm.js'
import { ensure } from './handlers/common.js'
import { addItems } from './inventory.js'
import { createEggs } from './eggs.js'
import { createCustomOrnaments } from './ornaments.js'
import { equipmentGuidStart } from './equipment-guid.js'
import { syncCurrencyMirrors, syncLinkPower, creditLinkPower } from './currency.js'
import { heroData } from './player.js'
import { mainHeroConfigId } from './main-hero.js'
import { changeTaskItem } from './task-items.js'
import { grantPlayerCardItem } from './player-card-items.js'
import { duplicateHeroItem, recordHeroAcquisition } from './hero-acquisition.js'
import duplicateHeroes from '../configs/custom-hero-gift-policy.json' with { type: 'json' }
import { grantPetSkin } from './pet-skins.js'
import { grantPlayerTitle } from './player-titles.js'
import { grantAppearanceReward } from './appearance-rewards.js'
import { grantEntryHeroFavor } from './hero-favor-rewards.js'
import { grantVehicle } from './vehicles.js'
import { grantWorldPoint } from './world-point-rewards.js'
import { ownedMountSaddles } from './mounts.js'
import { recordSoulessenceAcquisition } from './soulessence-acquisition.js'
import { observePermanentPetAcquisition, PetAcquisitionSource } from './pet-acquisition-context.js'
export { validateRewardDefinitions } from './reward-definitions.js'
function withProfileDisplayItem(reward) {
    // Current RewardManager.FilterSpecialSrc routes hero/soul parents to
    // profile presentation; AddVarItemsToFull reads only display_items for
    // normal cards. This child is display metadata, never another grant.
    if (reward.display_items !== undefined) return reward
    return { ...reward, display_items: [{ ...reward }] }
}
export function parseRewards(value, allowZero = false) {
    if (!value) return []
    return String(value)
        .split('|')
        .filter(Boolean)
        .map((token) => {
            const [itemtype, itemid, itemnum, ...rest] = token.split('#').map(Number)
            ensure(
                !rest.length &&
                    [itemtype, itemid].every((n) => Number.isSafeInteger(n) && n > 0) &&
                    Number.isSafeInteger(itemnum) &&
                    itemnum >= (allowZero ? 0 : 1) &&
                    itemnum <= 0xffffffff,
                'Malformed reward configuration',
                ErrorCode.GameConfig,
            )
            return { itemtype, itemid, itemnum }
        })
}
export function grantRewards(tables, state, rewards, depth = 0, context = {}) {
    ensure(depth <= 100, 'Reward recursion limit', ErrorCode.GameConfig)
    const granted = []
    // Detach once per grant batch, and only on a real addition. The caller
    // keeps the old reference for notification and rollback.
    // Only append-only grants within the same transaction may share this.
    // A replacement draft has different bag identities and is checked again.
    let books,
        saddles,
        checkedBags = context.checkedBags
    for (const original of rewards) {
        const reward = starterEchoReward(tables, state, original)
        const { itemtype, itemid, itemnum } = reward
        ensure(
            [itemtype, itemid, itemnum].every((x) => Number.isSafeInteger(x) && x > 0) && itemnum <= 0xffffffff,
            'Invalid reward quantity',
        )
        if (itemtype === 29) {
            granted.push(grantReputation(tables, state, itemid, itemnum))
            continue
        }
        if (itemtype === 1) {
            ensure(
                itemnum === 1 && isPermanentHero(tables, tables.find('hero', itemid)),
                'Unknown or nonunique reward hero',
                ErrorCode.GameConfig,
            )
            const heroes = state.player.heros_info.heros
            let hero = heroes.find((h) => h.conf_id === itemid && !h.trail)
            const previouslyOwned = !!hero
            if (!hero) {
                const mainId = mainHeroConfigId(tables, state.player.basic_info.sex)
                hero = heroData(itemid, state.player.basic_info.id, itemid === mainId ? 1 : 0)
                ensure(
                    !heroes.some((h) => h.guid === hero.guid),
                    'Reward hero identity collision',
                    ErrorCode.GameConfig,
                )
                heroes.push(hero)
                markAchievementSource(state, 'hero-roster')
            }
            if (state.home) ensureHomeDormitories(tables, state)
            recordHeroAcquisition(state, itemid, previouslyOwned)
            if (previouslyOwned && duplicateHeroes.otherRewards === 'grade-item') {
                const { item } = duplicateHeroItem(tables, tables.find('hero', itemid))
                granted.push(...grantRewards(tables, state, [item], depth, context))
                continue
            }
            granted.push(withProfileDisplayItem({ ...reward, guid: hero.guid }))
            continue
        }
        if (itemtype === 3) {
            const item = tables.find('common_item', itemid)
            ensure(item, 'Unknown reward item', ErrorCode.GameConfig)
            recordResourceAcquisition(state, itemtype, itemid, itemnum)
            const deadline =
                tables.timedStaminaItems && item.type === 100
                    ? staminaItemDeadline(tables, itemid, context.now)
                    : undefined
            addItems(state, [reward], context.grantedStacks, deadline)
            if (deadline && (!state.nextStaminaItemExpiry || state.nextStaminaItemExpiry > deadline))
                state.nextStaminaItemExpiry = deadline
            if (state.home) refreshAutoCropShortcut(tables, state, itemid)
        } else if (itemtype === 21) {
            ensure(itemnum === 1, 'World point reward is unique', ErrorCode.GameConfig)
            grantWorldPoint(tables, state, itemid)
            // Type 21 changes MapStore's unlock set via 9105, not a bag stack.
            // Current ResType has no 21 presentation; do not send an empty item card.
            continue
        } else if (itemtype === 20) {
            changeTaskItem(tables, state, itemid, itemnum)
        } else if (itemtype === 5) {
            const pets = createPets(tables, state, itemid, itemnum)
            for (const pet of pets) observePermanentPetAcquisition(state, pet, PetAcquisitionSource.Item)
            granted.push(...pets.map((p) => ({ itemtype: 5, itemid, itemnum: 1, guid: p.guid })))
            continue
        } else if (itemtype === 30) {
            const pets = createCustomizedPets(tables, state, itemid, itemnum)
            for (const pet of pets) observePermanentPetAcquisition(state, pet, PetAcquisitionSource.Item)
            granted.push(...pets.map((p) => ({ itemtype: 30, itemid, itemnum: 1, guid: p.guid })))
            continue
        } else if (itemtype === 9) {
            ensure(tables.find('soulessence', itemid), 'Unknown equipment', ErrorCode.SoulEssenceConfNotExist)
            const lock = context.soulessenceLock !== false
            const bag = state.player.soulessence_infos.soulessences
            ensure(itemnum <= 1000 && bag.length + itemnum <= 10000, 'Equipment bag limit')
            if (rewards.length > 1) checkedBags ??= new Set()
            let next = equipmentGuidStart(bag, state.nextEssenceGuid, itemnum, checkedBags)
            recordSoulessenceAcquisition(state, itemid)
            for (let i = 0; i < itemnum; i++) {
                const guid = next++
                bag.push({ guid, id: itemid, lv: 1, rank: 1, advance: 1, exp: 0, lock, wear_hero: '0' })
                granted.push(withProfileDisplayItem({ itemtype, itemid, itemnum: 1, guid: String(guid) }))
            }
            state.nextEssenceGuid = next
            continue
        } else if (itemtype === 17) {
            ensure(itemnum === 1, 'Player title reward is unique', ErrorCode.GameConfig)
            if (!grantPlayerTitle(tables, state, itemid)) continue
        } else if (itemtype === 34 || itemtype === 39) {
            ensure(itemnum === 1, 'Appearance reward is unique', ErrorCode.GameConfig)
            if (!grantAppearanceReward(tables, state, itemtype, itemid)) continue
        } else if (itemtype === 37) {
            ensure(itemnum === 1, 'Pet skin reward is unique', ErrorCode.GameConfig)
            if (!grantPetSkin(tables, state, itemid)) continue
        } else if (itemtype === 26) {
            ensure(itemnum === 1, 'Player card decoration is unique', ErrorCode.GameConfig)
            grantPlayerCardItem(tables, state, itemid)
        } else if (itemtype === 25) {
            ensure(tables.find('mount_saddle', itemid), 'Unknown mount saddle', ErrorCode.MountSaddleConfNotFound)
            const owned = ownedMountSaddles(tables, state)
            const add = !owned.includes(itemid)
            if (state.mountSaddles == null || (add && saddles !== state.mountSaddles))
                saddles = state.mountSaddles = [...owned]
            if (add) saddles.push(itemid)
        } else if (itemtype === 41) {
            ensure(itemnum === 1, 'Vehicle reward is unique', ErrorCode.GameConfig)
            const vehicle = grantVehicle(tables, state, itemid)
            if (vehicle) granted.push({ ...reward, guid: vehicle.guid })
            continue
        } else if (itemtype === 40) {
            ensureHome(tables, state)
            grantDormStyle(tables, state, itemid)
        } else if (itemtype === 28) {
            ensure(tables.find('library_readings', itemid), 'Unknown reading', ErrorCode.GameConfig)
            if (state.readingBooks?.[itemid]) continue
            if (!books || books !== state.readingBooks) books = state.readingBooks = { ...state.readingBooks }
            markAchievementSource(state, 'reading')
            books[itemid] = { book_id: itemid, book_state: 0 }
            granted.push({ itemtype, itemid, itemnum: 1 })
            continue
        } else if (itemtype === 13) {
            recordResourceAcquisition(state, itemtype, itemid, itemnum)
            addHomeBuildings(tables, state, itemid, itemnum)
        } else if (itemtype === 14) {
            if (rewards.length > 1) checkedBags ??= new Set()
            const eggs = createEggs(
                tables,
                state,
                itemid,
                itemnum,
                context.randomInt,
                context.eggConstraints,
                checkedBags,
                context.eggAffixBatches,
            )
            granted.push(...eggs.map((e) => ({ itemtype: 14, itemid, itemnum: 1, guid: String(e.guid) })))
            continue
        } else if (itemtype === 33) {
            if (rewards.length > 1) checkedBags ??= new Set()
            const ornaments = createCustomOrnaments(
                tables,
                state,
                itemid,
                itemnum,
                context.randomInt,
                context.forgeQuality,
                checkedBags,
            )
            // Type 33 is the generation recipe. The acquired item is an accessory
            // instance (type 15); CBT3 only initializes its card details in that branch.
            context.grantedOrnaments?.push(...ornaments)
            granted.push(
                ...ornaments.map((entry) => ({ itemtype: 15, itemid: entry.id, itemnum: 1, guid: String(entry.guid) })),
            )
            continue
        } else if (itemtype === 10) {
            const basic = state.player.basic_info
            if (itemid === 22) {
                // Non-level sources remain independent credits. Level-up22
                // entries are filtered below; none produce an empty item card.
                creditLinkPower(tables, state, itemnum)
                recordBattlePassAcquisition(tables, state, itemtype, itemid, itemnum)
                continue
            } else if (itemid === 1 || itemid === 2) {
                const key = itemid === 1 ? 'diamond' : 'gold'
                ensure(basic[key] + itemnum <= 0x7fffffff, 'Currency overflow')
                basic[key] += itemnum
                syncCurrencyMirrors(state.player)
            } else if (itemid === 205) {
                ensureHome(tables, state)
                creditTechnologyPoints(tables, state, itemnum)
            } else if (itemid === 4 && context.personalFavor) {
                grantEntryHeroFavor(tables, state, itemnum, context.personalFavor)
            } else if (itemid === 50 && context.battlePassExp) {
                const amount = context.battlePassExp(itemnum)
                if (amount > 0) granted.push({ ...reward, itemnum: amount })
                continue
            } else if (itemid === 1003) {
                ensureHome(tables, state)
                for (const text of grantHomeExperience(tables, state, itemnum))
                    granted.push(...grantRewards(tables, state, parseRewards(text), depth + 1, context))
            } else if (itemid === 14 && Array.isArray(context.petGuids)) {
                const changes = grantDuelPetExperience(tables, state, context.petGuids, itemnum, context.petExpProfiles)
                context.petExpChanges?.push(...changes)
            } else if (grantDuelAreaExperience(tables, state, itemid, itemnum)) {
                // Region currency is experience; its mirror stores the remainder.
            } else if (itemid === 10) {
                ensure(
                    Number.isSafeInteger(basic.exp + itemnum) && basic.exp + itemnum <= 0x7fffffff,
                    'Experience overflow',
                )
                // Migrate the pre-level credit before changing the derived total.
                ensureHome(tables, state)
                reconcileTechnologyPoints(tables, state)
                syncLinkPower(tables, state)
                basic.exp += itemnum
                const rows = tables.get('player_level'),
                    max = Math.max(...rows.map((x) => x.id))
                while (basic.lv < max) {
                    const row = tables.find('player_level', basic.lv)
                    ensure(
                        row && Number.isSafeInteger(row.exp) && row.exp > 0,
                        'Invalid player level curve',
                        ErrorCode.GameConfig,
                    )
                    if (basic.exp < row.exp) break
                    basic.exp -= row.exp
                    markAchievementSource(state, 'level')
                    basic.lv++
                    const next = tables.find('player_level', basic.lv),
                        rewards = parseRewards(next.reward).filter((r) => !(r.itemtype === 10 && r.itemid === 22))
                    if (rewards.length) granted.push(...grantRewards(tables, state, rewards, depth + 1, context))
                }
                syncLinkPower(tables, state)
                reconcileTechnologyPoints(tables, state)
            } else {
                if (itemid === 4) {
                    // TODO: migrate each legacy caller with its actual recipient
                    // evidence. Preserve existing non-repeat reward transactions
                    // for now; do not claim this global mirror is personal favor.
                    console.warn(
                        JSON.stringify({
                            event: 'missing-favor-context',
                            amount: itemnum,
                            map_id: state.world?.map_id,
                            compatibility: 'legacy-global-unallocated',
                        }),
                    )
                }
                const attrs = state.player.attr_infos.attrs
                let a = attrs.find((x) => x.attr_id === itemid)
                if (!a) {
                    a = { attr_id: itemid, attr_val: '0' }
                    attrs.push(a)
                }
                const n = BigInt(a.attr_val) + BigInt(itemnum)
                ensure(n <= 0xffffffffffffffffn, 'Currency overflow')
                a.attr_val = String(n)
                if (itemid === 103) recordCreditedHomeCurrency(state, itemtype, itemid, itemnum, context)
            }
        } else ensure(false, `Unsupported reward type ${itemtype}`, ErrorCode.InvalidProtoID)
        recordBattlePassAcquisition(tables, state, itemtype, itemid, itemnum)
        granted.push(reward)
    }
    return granted
}
