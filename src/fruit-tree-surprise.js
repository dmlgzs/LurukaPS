import policy from '../configs/perennial-crop-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const rules = policy.surpriseDrops
ensure(
    policy.origin === 'LOCAL' &&
        rules?.userApproved === true &&
        rules.chance === 'home_dnatree.harvestGold-base-failure-uniform-inclusive-cap' &&
        rules.scope === 'owner-and-cycle-seed' &&
        rules.award === 'one-uniform-additional-potential-fruit' &&
        rules.roll === 'sealed-at-cycle-start' &&
        rules.commit === 'successful-harvest-or-worker-storage' &&
        rules.legacy === 'no-unsealed-credit',
    'Unsupported tree surprise policy',
    ErrorCode.GameConfig,
)

const models = new WeakMap()
const basis = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 10000
function readModel(tables, seed) {
    const tree = tables.find('home_dnatree', seed.id)
    const rates = String(tree?.harvestGold ?? '')
        .split('|')
        .map(Number)
    const [base, min, max, cap] = rates
    const ids = String(seed.harvestSurprise).split('|').map(Number)
    const drops = ids.map((id) => tables.find('home_drop', id))
    if (
        tree?.treeType !== 2 ||
        tree.num !== 1 ||
        rates.length !== 4 ||
        !rates.every(basis) ||
        base <= 0 ||
        min > max ||
        base > cap ||
        seed.harvestSurprise_exp ||
        !ids.length ||
        new Set(ids).size !== ids.length ||
        !drops.every(
            (row) =>
                row?.isSurprise === 1 &&
                row.rate === 10000 &&
                row.minValue === 1 &&
                row.maxValue === 1 &&
                row.itemType === 3 &&
                row.dropPath &&
                !row.home_exp &&
                !row.technologyExp &&
                tables.find('common_item', Number(row.itemId)),
        ) ||
        new Set(drops.map((row) => row.itemId)).size !== drops.length
    ) {
        console.warn(
            '[fruit-tree-surprise]',
            JSON.stringify({ seed: seed.id, action: 'preserve-normal-harvest', reason: 'unsupported-pool' }),
        )
        return null
    }
    return { base, min, max, cap, drops }
}

export function fruitTreeSurpriseModel(tables, seed) {
    if (seed.harvestType !== 2 || !seed.harvestSurprise) return null
    let catalog = models.get(tables)
    if (!catalog) models.set(tables, (catalog = new Map()))
    if (!catalog.has(seed.id)) catalog.set(seed.id, readModel(tables, seed))
    return catalog.get(seed.id)
}

// Seal independent draws privately. Neither a cancelled planting nor the
// order in which trees were watered may advance the owner's shared chance.
export function reserveTreeSurprise(tables, seed, draw) {
    const model = fruitTreeSurpriseModel(tables, seed)
    if (!model) return
    const { min, max, drops } = model
    const roll = draw(10000),
        increment = min + (max > min ? draw(max - min + 1) : 0),
        selected = drops[draw(drops.length)]
    return {
        version: 1,
        roll,
        increment,
        min,
        max,
        base: model.base,
        cap: model.cap,
        drop_id: selected.id,
        itemid: Number(selected.itemId),
    }
}

// Called after worker admission and inside the same transaction as the
// bag/storage grant and next cycle. Never mutate the sealed normal rows.
export function settleTreeSurprise(tables, state, plan) {
    const draw = plan.surprise
    if (draw === undefined) return plan
    const seed = tables.find('home_seeds', plan.seed_id)
    const model = fruitTreeSurpriseModel(tables, seed)
    if (!model) return plan
    const choice = model.drops.find((row) => row.id === draw?.drop_id && Number(row.itemId) === draw.itemid)
    ensure(
        draw?.version === 1 &&
            basis(draw.base) &&
            draw.base > 0 &&
            basis(draw.cap) &&
            draw.base <= draw.cap &&
            basis(draw.min) &&
            basis(draw.max) &&
            basis(draw.roll) &&
            draw.roll < 10000 &&
            basis(draw.increment) &&
            draw.increment >= draw.min &&
            draw.increment <= draw.max,
        'Invalid sealed fruit tree surprise',
        ErrorCode.GameConfig,
    )
    // Rates can change between planting and harvest. Keep the accepted
    // terms, but never substitute a different item for a retired mapping.
    if (!choice) {
        console.warn(
            '[fruit-tree-surprise]',
            JSON.stringify({
                seed: plan.seed_id,
                drop: draw.drop_id,
                reason: 'unavailable-sealed-drop',
                action: 'preserve-normal-harvest',
            }),
        )
        return plan
    }
    const saved = state.home.treeSurprise
    ensure(
        saved === undefined ||
            (saved?.version === 1 &&
                saved.owner === state.player.basic_info.id &&
                saved.chances &&
                typeof saved.chances === 'object' &&
                !Array.isArray(saved.chances)),
        'Invalid tree surprise ledger',
        ErrorCode.GameConfig,
    )
    const previous = saved?.chances[plan.seed_id] ?? draw.base
    ensure(basis(previous), 'Invalid tree surprise progress', ErrorCode.GameConfig)
    const chance = Math.max(draw.base, Math.min(previous, draw.cap))
    const won = draw.roll < chance
    const next = won ? draw.base : Math.min(draw.cap, chance + draw.increment)
    state.home.treeSurprise = {
        version: 1,
        owner: state.player.basic_info.id,
        chances: { ...saved?.chances, [plan.seed_id]: next },
    }
    if (!won) return plan
    return {
        ...plan,
        rewards: [...plan.rewards, { itemtype: choice.itemType, itemid: draw.itemid, itemnum: 1 }],
        drop_ids: [...plan.drop_ids, choice.id],
    }
}
