import policy from '../configs/xiaoyu-buff-policy.json' with { type: 'json' }
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { arenaElementMetadata } from './npc-kibo-elements.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { currentBulletSourceScope } from './bullet-source-scope.js'

const caches = new WeakMap(),
    warned = new Set(),
    uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[xiaoyu-buff] ' + JSON.stringify({ reason, action: 'preserve-element-skip-unproven-statistic' }))
    } catch {}
}
function binding(tables) {
    if (caches.has(tables)) return caches.get(tables)
    let valid = false
    try {
        const metadata = arenaElementMetadata(policy.elementId)
        valid =
            policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.enabled === true &&
            policy.officiallyVerified === false &&
            policy.condition === 16065 &&
            policy.conditionName === 'XiaoyuBuff' &&
            policy.heroId === 101010 &&
            uint(policy.elementId) &&
            policy.elementId > 0 &&
            policy.source === 'fresh-native-self-block-buff-add' &&
            policy.actors === 'active-formation-heroes-including-active-trials' &&
            policy.amount === 'one-per-new-buff-instance' &&
            policy.identity === 'native-player-high32-and-time-element-low32' &&
            policy.history === 'new-accepted-adds-only' &&
            tables.find('common_condition', 16065)?.name === 'XiaoyuBuff' &&
            tables.find('common_condition', 16065)?.type === 0 &&
            tables.find('hero', 101010)?.isUsable === 1 &&
            metadata.status === 'resolved' &&
            metadata.type === 'ConfigTBuffElementParams' &&
            metadata.snapshot === false
    } catch {}
    if (!valid) diagnose('current-source-binding-unavailable')
    caches.set(tables, valid)
    return valid
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16065,
    heroId: 101010,
    stateKey: 'xiaoyuBuffProgress',
    diagnose,
})
export const xiaoyuBuffRule = progress.rule
export const xiaoyuBuffValue = progress.value
export function xiaoyuBuffAddCandidate(e) {
    return e.op === 1 && e.buff?.cfg_id === policy.elementId && e.buff.executor_id === e.tar_id
}

// Current BuffService.GetElementIndex, not a skill-start index or actor GUID.
function nativeCounter(value, owner) {
    if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value) || !uint(owner) || !owner) return null
    const id = BigInt(value)
    if (id > 0xffffffffffffffffn || id >> 32n !== BigInt(owner)) return null
    const counter = Number(id & 0xffffffffn)
    return (counter & 0xffff) !== 0 && counter >>> 16 < 0xffff ? counter : null
}
export function xiaoyuBuffObserver(c) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return { element() {}, finish() {} }
    let connection,
        last,
        initialized = false,
        targets,
        amount = 0n
    function initialize() {
        if (initialized) return last !== null
        initialized = true
        last = null
        if (!binding(c.tables) || progress.value(c.tables, c.state, [16065, 1]) === null) return false
        connection = currentBulletSourceScope(c).connection
        const marker = c.state.xiaoyuBuffProgress?.nativeReceipt
        if (
            marker !== undefined &&
            (!marker ||
                marker.version !== 1 ||
                typeof marker.connection !== 'string' ||
                !/^[a-f0-9]{64}$/.test(marker.connection) ||
                !uint(marker.counter) ||
                !marker.counter ||
                !(marker.counter & 0xffff) ||
                marker.counter >>> 16 >= 0xffff)
        ) {
            diagnose('invalid-committed-native-receipt')
            return false
        }
        last = marker?.connection === connection ? marker.counter : 0
        return true
    }
    function element(e, previous) {
        if (!xiaoyuBuffAddCandidate(e) || previous) return
        try {
            const counter = nativeCounter(e.uniqueId, c.id)
            if (counter === null) {
                diagnose('unsupported-native-element-identity')
                return
            }
            if (!initialize()) return
            if (!targets) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((g) => g.id === manager.cur_group),
                    ids = new Set(group?.heros.map((row) => row.hero_id) ?? [])
                targets = new Set(
                    [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)]
                        .filter((hero) => ids.has(hero.guid) && hero.conf_id === policy.heroId)
                        .map((hero) => hero.guid),
                )
            }
            if (!targets.has(e.tar_id)) return
            if (counter <= last) {
                if (counter < last) diagnose('late-or-recycled-native-counter')
                return
            }
            last = counter
            amount++
        } catch {
            diagnose('current-acquisition-source-unavailable')
        }
    }
    function finish() {
        if (amount && progress.record(c, amount))
            c.state.xiaoyuBuffProgress = {
                ...c.state.xiaoyuBuffProgress,
                nativeReceipt: { version: 1, connection, counter: last },
            }
    }
    return { element, finish }
}
