import policy from '../configs/npc-weather-progress-policy.json' with { type: 'json' }
import { arenaElementMetadata, arenaConfiguredInjections } from './npc-kibo-elements.js'
import { arenaElementOrigin } from './npc-kibo-origins.js'
import { arenaActionMillis, secondsToArenaMs } from './npc-kibo-time.js'
import { GameError } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { worldItemServerSpawner } from './world-object-aoi.js'

const object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    positive = (v) => uint(v) && v > 0,
    guid = (v) => typeof v === 'string' && /^[1-9][0-9]*$/.test(v) && BigInt(v) <= 0xffffffffffffffffn,
    millis = (v) => Number.isSafeInteger(v) && v >= 0,
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[npc-weather-progress] ' + JSON.stringify({ reason, action: 'preserve-history-continue-battle' }))
    } catch {
        /* Optional progress cannot block combat. */
    }
}
function configured() {
    return (
        policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.goal === 'first-observed-owned-weather-controller-injection' &&
        policy.source === 'admitted-deployed-pet-or-trainer-known-skill' &&
        policy.proof === 'observed-parent-add-and-native-system6-configured-child' &&
        policy.legacy === 'no-source-free-rebuild-or-completed-match-backfill' &&
        positive(policy.weatherEntity?.objectId) &&
        policy.weatherEntity.guidKind === 26
    )
}
export function npcWeatherEntityGuid(tables, state) {
    if (!configured() || !positive(state.world?.map_id)) return null
    try {
        const row = tables.find('worldmap_' + state.world.map_id, policy.weatherEntity.objectId)
        if (!row || row.cityId !== state.world.map_id || !worldItemServerSpawner(tables, row.spawnerId)) return null
        // The Native API names the same shared world item in every arena.
        // Validate its current map source, rather than admitting any actor as
        // a weather target or guessing from a pet/config ID prefix.
        return ((BigInt(policy.weatherEntity.guidKind) << 56n) | BigInt(row.id)).toString()
    } catch (error) {
        if (
            error?.code !== 'ENOENT' &&
            (!(error instanceof GameError) || ![ErrorCode.GameConfig, ErrorCode.SpawnerConfIsNull].includes(error.code))
        )
            throw error
        diagnose('weather-world-item-source-unavailable')
        return null
    }
}
function progress(state) {
    const saved = state.npcDuelWeatherProgress,
        owner = state.player?.basic_info?.id
    if (!positive(owner)) return null
    if (saved === undefined) return { first: null }
    const f = saved?.first
    if (
        !object(saved) ||
        saved.version !== 1 ||
        saved.ownerId !== owner ||
        saved.revision !== 1 ||
        !object(f) ||
        f.proof !== 'observed-native-weather-injection' ||
        ![f.parent_uid, f.parent_executor, f.child_uid, f.child_target, f.actor, f.source_guid, f.source_index].every(
            guid,
        ) ||
        ![f.parent_config, f.child_config, f.skill_id, f.map_id, f.duel_id, f.generation].every(positive) ||
        !millis(f.observed_at_ms) ||
        !['pet', 'trainer'].includes(f.source_kind) ||
        !Array.isArray(f.paths) ||
        !f.paths.length ||
        f.paths.some((p) => typeof p !== 'string' || !p.length)
    ) {
        diagnose('unverifiable-first-weather-receipt')
        return null
    }
    return saved
}
export function npcWeatherProgressRule(tables, tokens) {
    if (!Array.isArray(tokens) || tokens.length !== 2 || tokens[0] !== 15061 || tokens[1] !== 1 || !configured())
        return false
    const row = tables.find('common_condition', 15061)
    return row?.name === 'KiboDuelWeather' && row.type === 0
}
export function npcWeatherProgressValue(tables, state, tokens) {
    if (!npcWeatherProgressRule(tables, tokens)) return null
    const saved = progress(state)
    return saved ? (saved.first ? 1 : 0) : null
}
function ownedSource(run, actor, skill) {
    const pet = run.actors?.[actor]
    if (pet?.camp === 1 && positive(pet.skill_levels?.[skill]) && (run.in_fight?.[actor] || run.ever_summoned?.[actor]))
        return { kind: 'pet', source_guid: pet.source_guid }
    if (
        actor === run.trainer_guid &&
        Array.isArray(run.trainer_skill_infos) &&
        run.trainer_skill_infos.some((r) => r.skill_id === skill)
    )
        return { kind: 'trainer', source_guid: actor }
    return null
}
export function observeNpcWeatherExecution(c, event) {
    // MultipleSyncElement(Add) precedes Execute. The child emitted with native
    // System6/parent UID proves WeatherControlElement reached its injection.
    if (
        !configured() ||
        event.op !== 1 ||
        event.verify_info?.source_type !== 6 ||
        !guid(event.parentUniqueId) ||
        !guid(event.uniqueId)
    )
        return false
    if (
        String(event.verify_info.related_index ?? '0') !== '0' ||
        String(event.verify_info.source_id ?? '0') !== '0' ||
        String(event.buff?.source_behavior_id ?? '0') !== '0'
    )
        return false
    const run = c.state.combat?.npcDuel,
        campaign = c.state.multiCampaign
    if (
        !run ||
        run.result ||
        run.map_id !== c.state.world.map_id ||
        run.entities_sent === false ||
        campaign?.duel_id !== run.duel_id ||
        campaign.arena_status !== 4
    )
        return false
    const duel = c.tables.find('kibo_duel', run.duel_id)
    if (
        duel?.type !== 1 ||
        duel.duelMode !== 1 ||
        !Number.isFinite(run.regular_started_at) ||
        !Number.isFinite(run.end_at)
    )
        return false
    let at
    try {
        at = arenaActionMillis(c)
    } catch (error) {
        if (!(error instanceof GameError) || error.code !== ErrorCode.InvalidTime) throw error
        diagnose('unverifiable-weather-clock')
        return false
    }
    if (!millis(at)) return false
    if (at < secondsToArenaMs(run.regular_started_at) || at >= secondsToArenaMs(run.end_at)) return false
    const saved = progress(c.state)
    if (!saved || saved.first) return false
    const parent = c.state.combat.elements?.[event.parentUniqueId]
    if (
        !parent ||
        parent.op !== 1 ||
        parent.uniqueId !== event.parentUniqueId ||
        !guid(parent.uniqueId) ||
        !guid(parent.tar_id) ||
        !guid(event.tar_id) ||
        !parent.buff
    )
        return false
    if (parent.tar_id !== npcWeatherEntityGuid(c.tables, c.state)) return false
    const metadata = arenaElementMetadata(parent.buff.cfg_id)
    if (metadata.status !== 'resolved' || metadata.type !== 'ConfigTWeatherControlElementParams') return false
    const relation = arenaConfiguredInjections(metadata.id, event.buff?.cfg_id)
    if (relation.status !== 'configured' || relation.paths.some((p) => p.policy !== 'own')) return false
    let origin
    try {
        origin = arenaElementOrigin(c, parent.verify_info, parent.buff.source_behavior_id)
    } catch (error) {
        if (!(error instanceof GameError) || ![ErrorCode.GameConfig, ErrorCode.InvalidArgument].includes(error.code))
            throw error
        diagnose('unverifiable-stored-weather-origin')
        return false
    }
    if (origin.status !== 'resolved' || !positive(origin.skill_id)) return false
    if (origin.actor === '0' && origin.via !== 'source-param') return false
    // A retained source-param record explicitly contains its caster even if
    // the bounded origin index was evicted. Never guess it from a config ID.
    const actor = origin.actor === '0' ? String(parent.buff.source_id ?? '0') : origin.actor,
        source = ownedSource(run, actor, origin.skill_id),
        sourceIndex = String(origin.index ?? parent.verify_info?.battle_index ?? '0')
    if (!source || !guid(actor) || !guid(source.source_guid) || !guid(sourceIndex)) return false
    if (
        ![parent.buff.source_id, parent.buff.attacker_id].some((id) => String(id ?? '0') === actor) ||
        // Native SetExecutor(attacker,executor,source,creator) supplies the
        // parent's executor as child attacker/source, not its skill caster.
        ![event.buff?.source_id, event.buff?.attacker_id].some((id) => String(id ?? '0') === parent.tar_id)
    )
        return false
    c.state.npcDuelWeatherProgress = {
        version: 1,
        ownerId: c.state.player.basic_info.id,
        revision: 1,
        first: {
            proof: 'observed-native-weather-injection',
            map_id: run.map_id,
            duel_id: run.duel_id,
            generation: run.generation,
            parent_uid: event.parentUniqueId,
            parent_executor: parent.tar_id,
            parent_config: metadata.id,
            child_uid: event.uniqueId,
            child_target: event.tar_id,
            child_config: event.buff.cfg_id,
            actor,
            source_guid: source.source_guid,
            source_kind: source.kind,
            skill_id: origin.skill_id,
            source_index: sourceIndex,
            observed_at_ms: at,
            paths: relation.paths.map((p) => p.path),
        },
    }
    return true
}
