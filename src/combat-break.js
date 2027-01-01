import { readDraftField } from './dirty-rows.js'
import delayPolicy from '../configs/delay-break.json' with { type: 'json' }
import { recordEnemyBreak } from './enemy-break-progress.js'
import { notifyEnemyBreakAchievements } from './achievements.js'
import model from '../configs/current-break-effects.json' with { type: 'json' }
import catalogue from '../configs/current-break-catalog.json' with { type: 'json' }
import { breakActor, breakProperty, enemyBreakBases } from './combat-break-properties.js'
import { combatPropertyConfig } from './npc-kibo-properties.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'
import { isBreakCombineHeld, breakCombineDue, tickBreakCombines } from './combat-break-combine.js'
import {
    observeJointStrikePoints,
    consumeJointStrikeHit,
    jointStrikeDue,
    tickJointStrikes,
} from './combat-joint-strike.js'
import { pairs } from './battle.js'
import { enemyDefinition } from './enemy-state.js'
import { activeSceneRun } from './scene-mode.js'
import { combatEnemyRoot, combatEnemyReportIsCurrent } from './combat-enemy-lifecycle.js'
import { boundedSet } from './combat-state.js'
import { observeArtifactSources } from './source-diagnostics.js'
import { ensure } from './handlers/common.js'
import { combatSessionScope } from './combat-hurt-receipts.js'
import {
    damageRecord,
    effectValues,
    effectRecord,
    writeDamageRecord,
    ownDamageRecord,
    endDamageRecord,
    recordBreakReceipt,
} from './damage-journal.js'
import { ErrorCode } from './error-codes.js'
const acceptedHurtBreakEdges = new WeakSet()
const recordMapDrafts = new WeakMap()
const dataJournals = new WeakMap()
const indexedKey = (id) => {
    // Canonical indices below 2^32-1 have at most ten decimal characters.
    if (id.length > 10) return false
    const n = Number(id)
    return n >= 0 && n < 0xffffffff && Number.isInteger(n) && String(n) === id
}

function copyDamageJournal(source) {
    const symbols = dataJournals.get(source)
    let copy, seedKeys
    if (symbols) {
        // Only this module writes these enumerable data-property maps. Keep a
        // fresh map for rollback; UID writes cannot change the Symbol keys.
        copy = Object.create(null)
        seedKeys = Object.keys(source)
        for (const key of seedKeys) copy[key] = source[key]
        for (const key of symbols) copy[key] = source[key]
        Object.setPrototypeOf(copy, Object.prototype)
    } else copy = { ...source }
    dataJournals.set(copy, symbols ?? Object.getOwnPropertySymbols(copy))
    return { map: copy, seedKeys }
}

function writableRecordMap(c, field) {
    const battle = c.state.combat
    let frame = recordMapDrafts.get(c)
    if (frame?.battle !== battle) {
        frame = { battle, maps: {} }
        recordMapDrafts.set(c, frame)
    }
    let draft = frame.maps[field]
    if (!draft || draft.map !== battle[field]) {
        draft = field === 'breakDamageElements' ? copyDamageJournal(battle[field]) : { map: { ...battle[field] } }
        battle[field] = draft.map
        frame.maps[field] = draft
    }
    return draft
}
function saveJournalEntry(c, field, id, record) {
    if (field === 'breakDamageElements' && writeDamageRecord(c.state.combat, id, record)) return
    const draft = writableRecordMap(c, field),
        map = draft.map
    if (Object.hasOwn(map, id)) {
        map[id] = record
        return
    }
    if (draft.keys === undefined) {
        const keys = draft.seedKeys ?? Object.keys(map)
        draft.seedKeys = undefined
        // Object.keys on our plain maps lists every array index before other strings.
        draft.keys = keys.length && indexedKey(keys[0]) ? null : keys
        draft.head = 0
    }
    // Native uint64 UIDs follow insertion order. Numeric legacy/test keys use
    // Object.keys ordering, so keep the original bounded writer for them.
    if (draft.keys === null || indexedKey(id)) {
        draft.keys = null
        return boundedSet(map, id, record, 2048)
    }
    if (draft.keys.length - draft.head >= 2048) delete map[draft.keys[draft.head++]]
    draft.keys.push(id)
    if (draft.head >= 2048) {
        draft.keys = draft.keys.slice(draft.head)
        draft.head = 0
    }
    map[id] = record
}

observeArtifactSources('combat-break-effects', model.sources)
const F = Math.fround
const warnings = new Set()
function diagnostic(kind, id) {
    const key = `${kind}:${id}`
    if (warnings.has(key)) return
    if (warnings.size >= 1024) warnings.delete(warnings.values().next().value)
    warnings.add(key)
    console.warn('[combat-break]', JSON.stringify({ event: kind, id }))
}
const configFor = (id) => catalogue.elements[id]?.config
observeArtifactSources('combat-break-catalog', catalogue.sources)
// Current FormulaUtility.CalculateAttribute0600fa7b, BattlePropertyData
// SetPropertyId0600b1b2/GetPropertyValue0600b1b3. Timing uses battle_info's
// isCalRatio, not the display's isRatio or enemy.breakPoint (small-break %).
export function enemyBreakProperties(tables, definition) {
    const pack = tables.find('enemy_pack', definition.pack_id),
        enemy = tables.find('enemy', definition.config_id),
        property = tables.find('unit_property', pack?.propertyId || enemy?.propertyId),
        base = tables.find('template_value', property?.baseAttributeId),
        growth = tables.find(
            'template_value',
            (3000 + (pack?.templateID || enemy?.enemyType)) * 1000 + definition.level,
        )
    ensure(base && growth, 'Enemy break templates unavailable', ErrorCode.GameConfig)
    const bases = enemyBreakBases(base, growth)
    const value = (id, normalized) => {
        const row = combatPropertyConfig(tables, id)
        ensure(row, 'Enemy break attribute unavailable', ErrorCode.GameConfig)
        const ratio = normalized ? (row.isCalRatio === 1 ? 10000 : row.isCalRatio === 2 ? 1000 : 1) : 1,
            raw = bases[id]?.base ?? (row.attrDefault === -10000 ? 0 : row.attrDefault)
        let result = F(raw / ratio)
        if (row.useMininumValue) result = Math.max(result, F(row.minimumValue / ratio))
        if (row.useMaximumValue) result = Math.min(result, F(row.maximumValue / ratio))
        return result
    }
    const max = Math.trunc(value(201, false)),
        breakMs = Math.round(value(219, true) * 1000),
        endMs = Math.round(value(220, true) * 1000)
    ensure(
        max > 0 && max <= 0x7fffffff && breakMs > 0 && endMs >= 0 && Number.isSafeInteger(breakMs + endMs),
        'Enemy break attributes are invalid',
        ErrorCode.GameConfig,
    )
    const normalized = (id) => value(id, true)
    return { max, breakMs, endMs, delayMs: Math.round(normalized(217) * 1000), recoverRate: normalized(218) }
}
function current(state, id, record) {
    const battle = state.combat,
        activation = battle?.enemyActivations?.[combatEnemyRoot(id)]
    return (
        battle?.map_id === state.world.map_id &&
        !state.sharedTeamRun &&
        !battle.npcDuel &&
        activation?.active &&
        activation.generation === record.generation &&
        activation.packIds[Number((BigInt(id) >> 32n) & 0xffffffn)] === record.pack_id &&
        battle.entities?.[id]?.hp !== 0 &&
        !(battle.enemyTerminals?.[id]?.generation === record.generation && battle.enemyTerminals[id].hp === 0)
    )
}
function publish(c, id, record, weakState, value, ms, oneBreak = false, attackerId = '0') {
    const val = {
        val: value,
        max_val: record.max,
        weak_state: weakState,
        chg_time_p: String(ms),
        ...(record.count ? { weak_break_times: record.count } : {}),
        ...(oneBreak ? { use_one_break: true } : {}),
    }
    writableRecordMap(c, 'breakValues').map[id] = {
        ...val,
        generation: record.generation,
        pack_id: record.pack_id,
        updated_at: c.now,
    }
    c.push('CSProtoFightBreakNtf', { infos: [{ tarId: id, attackerId, val }] })
}
// Called after the normal element journal has applied each row. An add and
// delete in the same batch still executes once, in their actual sender order.
function observeProfileBreakElement(c, e) {
    if (e.op !== 1 || c.state.sharedTeamRun || c.state.combat?.npcDuel) return
    const effect = model.effects.find((row) => row.elementId === e.buff?.cfg_id)
    if (!effect) return
    ensure(
        model.format === 1 &&
            effect.coefficient === -10000 &&
            effect.formulaId === 10003 &&
            c.tables.find('element_formula', 10003)?.functionOutput === 'target.WEAKNESS_POINT_MAX[0]*A/10000',
        'Server break effect formula is unavailable',
        ErrorCode.GameConfig,
    )
    const battle = c.state.combat,
        id = e.tar_id,
        buff = e.buff,
        activation = battle.enemyActivations?.[combatEnemyRoot(id)],
        cast = battle.skills?.[id],
        time = e.verify_info?.op_time
    if (
        !activation?.active ||
        !cast ||
        cast.skill?.skill_id !== effect.skillId ||
        buff.from_type !== 1 ||
        buff.from_params !== effect.skillId ||
        e.verify_info?.source_type !== 1 ||
        String(e.verify_info.source_id) !== String(effect.behaviorId) ||
        buff.attacker_id !== id ||
        buff.executor_id !== id ||
        buff.creator_id !== id ||
        !time ||
        !combatEnemyReportIsCurrent(c.state, id, time) ||
        BigInt(time) < BigInt(cast.op_time ?? '0') ||
        BigInt(time) > BigInt(c.arena_now_ms + 5000)
    )
        return
    const definition = enemyDefinition(c.tables, c.state, id, c.fixedSpawns),
        slot = Number((BigInt(id) >> 32n) & 0xffffffn)
    if (
        !definition ||
        definition.npc_duel ||
        definition.pack_id !== activation.packIds[slot] ||
        !(battle.entities?.[id]?.hp > 0) ||
        battle.entities[id].alive_state !== 0
    )
        return
    const skills = pairs(c.tables.find('enemy', definition.config_id)?.skillList)
    if (![...skills.values()].includes(effect.skillId)) return
    if (lockPercent(c, id) >= 10000) return
    const key = JSON.stringify([
        battle.runtimeEpoch,
        activation.generation,
        id,
        cast.op_time,
        effect.skillId,
        effect.behaviorId,
    ])
    if (battle.serverBreakReceipts?.[key]) return
    battle.serverBreakReceipts = { ...battle.serverBreakReceipts }
    boundedSet(battle.serverBreakReceipts, key, { element_id: effect.elementId, time: c.now }, 256)
    const record = breakRecord(c, id)
    if (record) changePoints(c, id, record, -record.max, false, id)
}

function dynamicEnabled(c, definition) {
    return (
        c.tables.find('world_city', c.state.world.map_id)?.type !== 1 &&
        [2, 3].includes(c.tables.find('enemy_pack', definition.pack_id)?.EnableDynamicToughness ?? 0)
    )
}
function dynamicRate(c, id, definition, generation, count) {
    const pack = c.tables.find('enemy_pack', definition.pack_id)
    if (!dynamicEnabled(c, definition)) return 0
    const entries = pairs(pack.Nmax),
        keys = [...entries.keys()].filter((n) => n > 0 && n <= count)
    return keys.length ? entries.get(Math.max(...keys)) : 0
}
const roundEven = (number) => {
    const floor = Math.floor(number),
        fraction = number - floor
    return fraction < 0.5 ? floor : fraction > 0.5 ? floor + 1 : floor % 2 ? floor + 1 : floor
}
const parameterCatalogues = new WeakMap()
export function currentElementParameters(c, configId, config, skill, level) {
    let catalogue = parameterCatalogues.get(c.tables)
    if (!catalogue) {
        catalogue = new Map()
        for (const row of c.tables.get('skillsub_ele_value'))
            catalogue.set(`${row.elementId}:${row.skillId}:${row.level}`, row.valueParam)
        parameterCatalogues.set(c.tables, catalogue)
    }
    const overrides = pairs(catalogue.get(`${configId}:${skill}:${level}`)),
        parameters = config.functionParams.slice()
    for (const [key, value] of overrides) parameters[key - 1] = value
    return parameters
}
function weaknessFormula(c, record, configId, config, hurt, max) {
    const formula = config.baseIntParams[1],
        skill = hurt.skill_id ?? record.skill,
        source = breakActor(c, record.source),
        p = currentElementParameters(c, configId, config, skill, source?.skills?.[skill] ?? 1),
        expression = c.tables.find('element_formula', formula)?.functionOutput,
        atk = () =>
            breakProperty(c, record.attacker, 1, false, config.types, 0, config.snapshot ? record.snapshot : null)
    if ([2, 107210].includes(formula) && atk() === null) {
        diagnostic('unavailable-weakness-attack-source', record.attacker)
        return null
    }
    if (formula === 5 && expression === 'A') return F(p[0])
    if (formula === 10003 && expression === 'target.WEAKNESS_POINT_MAX[0]*A/10000') return F(F(max * p[0]) / 10000)
    if (formula === 107210 && expression === 'F_MIN(self.ATK[0]*B/10000,target.WEAKNESS_POINT_MAX[0]*A/10000)')
        return Math.min(F(F(atk() * p[1]) / 10000), F(F(max * p[0]) / 10000))
    if (
        formula === 2 &&
        expression ===
            '(self.ATK[0]*(A*(10000+IF(source.HERO_GRADE>=1,Q,0)+IF(source.HERO_GRADE>=2,R,0)+IF(source.HERO_GRADE>=4,S,0)+IF(source.HERO_GRADE>=6,U,0))/10000))/10000'
    ) {
        const grade = breakActor(c, record.source)?.grade
        if (!Number.isInteger(grade)) {
            diagnostic('unavailable-source-hero-grade', record.source)
            return null
        }
        let rate = F(10000)
        for (const [threshold, index] of [
            [1, 16],
            [2, 17],
            [4, 18],
            [6, 20],
        ])
            if (grade >= threshold) rate = F(rate + p[index])
        return F(F(atk() * F(F(p[0] * rate) / 10000)) / 10000)
    }
    diagnostic('unsupported-weakness-formula', formula)
    return null
}
// Ordinary1.0 sender never sets change_break_val and SyncBreakData is empty.
// Shared element identity/time matching. Damage type comes from the current
// typed config, never from the claimed HP or an unrelated element template.
function matchingDamageElement(c, hurt, generation) {
    const battle = c.state.combat,
        record = damageRecord(battle, hurt.element_uniqueId),
        id = hurt.tar_id,
        config = record && configFor(record.config_id),
        // Current AddDamageData leaves Hurt.verifyInfo unset. Its correlated
        // damage-element report carries the actual expanded verification time.
        // Keep explicit Hurt timing authoritative; never substitute wall time
        // or an unverified begin_time when both verified sources are missing.
        eventTime = hurt.verify_info?.op_time ?? record?.report_time
    if (
        !record ||
        !config ||
        record.target !== id ||
        record.attacker !== hurt.from_id ||
        record.generation !== generation ||
        !eventTime ||
        !combatEnemyReportIsCurrent(c.state, id, eventTime) ||
        BigInt(eventTime) < BigInt(record.begin_time ?? '0')
    )
        return null
    return { record, config, eventTime }
}
export function currentServerDamageElement(c, hurt, requiredDamageType) {
    const battle = c.state.combat
    if (c.state.sharedTeamRun || battle?.npcDuel || battle?.map_id !== c.state.world.map_id) return null
    const record = damageRecord(battle, hurt.element_uniqueId)
    if (!record || (requiredDamageType !== undefined && configFor(record.config_id)?.damageType !== requiredDamageType))
        return null
    const activation = battle.enemyActivations?.[combatEnemyRoot(hurt.tar_id)]
    if (!activation?.active) return null
    const matched = matchingDamageElement(c, hurt, activation.generation)
    return matched?.config.family?.includes('DamageElementParams') ? matched : null
}
export function matchesAcceptedHurtBreakEdge(c, edge) {
    if (!acceptedHurtBreakEdges.has(edge)) return false
    const battle = c.state.combat,
        activation = battle?.enemyActivations?.[combatEnemyRoot(edge.id)]
    return (
        battle?.map_id === c.state.world.map_id &&
        activation?.active === true &&
        activation.generation === edge.next.generation &&
        battle.serverBreaks?.[edge.id] === edge.next &&
        edge.previous.value > 0 &&
        ![1, 2].includes(edge.previous.weak_state) &&
        edge.next.value === 0 &&
        edge.next.weak_state === 1 &&
        battle.entities?.[edge.id]?.hp > 0 &&
        edge.next.attacker === edge.hurt.from_id &&
        edge.damage.attacker === edge.hurt.from_id
    )
}
// A removal cannot introduce a blocker. Adds and layer updates invalidate
// this report-local proof before the next hit. Mixed rosters use the old scan.
export function canBreakTarget(c, id) {
    const view = effectValues(c.state.combat, c)
    if (!view) return true
    const { token, rows } = view
    // Native Combine reports the incoming object before merging and freeing
    // it. Keep its provenance, but only active receivers can block Break.
    if (rows.every((row) => row && (row.op === 7 || configFor(row.buff?.cfg_id)?.canBreak !== false))) {
        c.unrestrictedElements = token
        return true
    }
    return !rows.some((row) => row.tar_id === id && row.op !== 7 && configFor(row.buff?.cfg_id)?.canBreak === false)
}
// CombatNumericalCalculation_ExternalServices.ignoreiDungeonLevelPressure
// (0600e565). A missing dungeon definition is not an exemption. The separate
// rogue-room route requires an active rogue manager, absent from this server.
function ignoresLevelPressure(c) {
    const type = c.tables.find('world_city', c.state.world.map_id)?.type
    if (type !== 2 && type !== 12 && type !== 26 && type !== 27) return false
    const id = activeSceneRun(c.state)?.dungeon_id
    const dungeon = id && c.tables.find('dungeon', id)
    return !!dungeon && dungeon.levelSuppressionEnabled !== 1
}

export function breakLevelPressure(c, attacker, target) {
    if (!attacker.player || attacker.camp !== 2 || target?.camp !== 1 || target.level <= attacker.level) return 1
    // The 1.0 provider looks up TDEnemyPack by ICombatNumericalUnit.configId,
    // populated from enemyId, even when enemyPackId differs.
    if (c.tables.find('enemy_pack', target.enemy.config_id)?.levelpressureType !== 1) return 1
    if ((c.ignoreBreakPressure ??= ignoresLevelPressure(c))) return 1
    return F(c.tables.find('template_levelpressure', 1000 + target.level - attacker.level)?.break_levelpressure ?? 1)
}

export function observeServerBreakHurt(c, hurt, lethal = false) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel || !hurt.element_uniqueId || hurt.element_uniqueId === '0')
        return
    // Compute native WeaknessPointChange inputs; HP loss is not a Break amount.
    const battle = c.state.combat,
        id = hurt.tar_id,
        points = breakRecord(c, id),
        matched = points && matchingDamageElement(c, hurt, points.generation)
    if (!matched) return
    const { record, config, eventTime } = matched
    // ControlProperty.get_inWeakState excludes little Break (3/4). Later
    // hits can still deplete the bar, including the second joint attack.
    if ([5, 11].includes(config.damageType) || [1, 2, 5].includes(points.weak_state)) return
    const attacker = breakActor(c, record.attacker)
    if (!attacker) return diagnostic('unavailable-break-attacker', record.attacker)
    const defender = breakActor(c, id)
    if (!defender?.enemy) return
    const target = (property, normalized = true) => breakProperty(c, id, property, normalized, config.types),
        min = target(215, false),
        max = target(216, false),
        physical = target(202),
        element = target(205 + config.damageElementalType),
        coefficient = F(config.weakBreakDamageRate / 10000)
    let amount
    if (config.damageType === 8) {
        const formula = weaknessFormula(c, record, record.config_id, config, hurt, points.max)
        if (formula === null) return
        amount = F(F(F(physical * target(205)) * Math.max(formula, 1)) * coefficient)
    } else {
        // Current SkillDmgUp06000319 uses the attacker's property222 when
        // GetSkillTags resolves a row (even an empty tag list). Its GetValue
        // call honors the damage element snapshot, like Break ability below.
        const skillFactor = arenaSkillLogic(c.tables, Number(hurt.skill_id ?? record.skill))
                ? breakProperty(
                      c,
                      record.attacker,
                      222,
                      true,
                      config.types,
                      0,
                      config.snapshot ? record.snapshot : null,
                  )
                : 1,
            ability = breakProperty(
                c,
                record.attacker,
                230,
                false,
                config.types,
                0,
                config.snapshot ? record.snapshot : null,
            ),
            pressure = breakLevelPressure(c, attacker, defender)
        if (ability === null) return diagnostic('unavailable-break-ability', record.attacker)
        if (skillFactor === null) return diagnostic('unavailable-break-skill-efficiency', record.attacker)
        amount = F(F(F(F(F(ability * coefficient) * skillFactor) * physical) * element) * pressure)
    }
    if (max > 0) amount = Math.min(amount, max)
    if (min > 0) amount = Math.max(amount, min)
    ensure(
        Number.isFinite(amount) && Math.abs(amount) <= 0x7fffffff,
        'Invalid computed break amount',
        ErrorCode.GameConfig,
    )
    const oneBreak = !!config.useOneBreak,
        enemy = oneBreak && c.tables.find('enemy', defender.enemy.config_id),
        force = oneBreak && points.value < F(points.max * F((enemy?.breakPoint ?? 0) / 10000)) && canBreakTarget(c, id)
    const delta = force ? -points.max : -roundEven(amount)
    // A killing hit still carries its point loss in 10706. Compute against
    // the live bar before retirement, without starting a downed enemy's
    // recovery timer or counting a new Break on an already lethal event.
    if (lethal) return { change: Math.trunc(nextPoints(c, id, points, delta, force)) - Math.trunc(points.value) }
    // Different damage ticks of a DOT share an element UID. Native damage
    // indices or verify battle indices distinguish those ticks from retries.
    const index = hurt.dmg_inc_id || hurt.verify_info?.battle_index,
        key = JSON.stringify([battle.runtimeEpoch, points.generation, id, hurt.element_uniqueId, index || eventTime])
    const recorded = recordBreakReceipt(battle, key)
    if (recorded === false) return
    if (recorded === null) {
        if (battle.serverBreakHurtReceipts?.[key]) return
        saveJournalEntry(c, 'serverBreakHurtReceipts', key, true)
    }
    changePoints(c, id, points, delta, force, record.attacker, oneBreak, enemy?.kinsHitTime)
    const next = battle.serverBreaks[id],
        change = Math.trunc(next.value) - Math.trunc(points.value)
    if (points.value > 0 && ![1, 2].includes(points.weak_state) && next?.weak_state === 1 && next.value === 0) {
        const edge = Object.freeze({ id, previous: points, next, hurt, damage: record })
        acceptedHurtBreakEdges.add(edge)
        return { change, edge }
    }
    return { change }
}
function breakRecord(c, id) {
    const battle = c.state.combat,
        activation = battle.enemyActivations?.[combatEnemyRoot(id)]
    if (!activation?.active || battle.entities?.[id]?.hp === 0) return null
    const previous = battle.serverBreaks?.[id]
    if (previous && current(c.state, id, previous)) return previous
    const definition = enemyDefinition(c.tables, c.state, id, c.fixedSpawns)
    if (!definition || definition.npc_duel) return null
    const actor = breakActor(c, id),
        raw = actor && breakProperty(c, id, 201, false)
    if (!(raw > 0)) return null
    const properties = enemyBreakProperties(c.tables, definition),
        savedCount = battle.serverBreakCounts?.[id],
        count = savedCount?.generation === activation.generation ? savedCount.count : 0,
        rate = dynamicRate(c, id, definition, activation.generation, count),
        max = Math.trunc(F(raw * F(1 + rate / 10000))),
        saved = battle.breakValues?.[id],
        value = saved?.generation === activation.generation ? Math.max(0, Math.min(max, saved.val)) : max,
        ms = c.arena_now_ms ?? c.now * 1000
    return {
        ...properties,
        max,
        generation: activation.generation,
        pack_id: definition.pack_id,
        count,
        value,
        weak_state: 0,
        attacker: '0',
        last_damage_ms: ms,
        last_tick_ms: ms,
        next_ms: ms + 1000,
    }
}
function saveRecord(c, id, record) {
    writableRecordMap(c, 'serverBreaks').map[id] = record
}
function enterBreaking(c, id, record, ms, oneBreak) {
    const definition = enemyDefinition(c.tables, c.state, id, c.fixedSpawns),
        count = dynamicEnabled(c, definition) ? Math.min(0x7fffffff, (record.count ?? 0) + 1) : 0,
        oldRate = dynamicRate(c, id, definition, record.generation, record.count ?? 0),
        newRate = dynamicRate(c, id, definition, record.generation, count),
        max = Math.trunc(F(F(record.max / F(1 + oldRate / 10000)) * F(1 + newRate / 10000)))
    writableRecordMap(c, 'serverBreakCounts').map[id] = { generation: record.generation, count }
    return {
        ...record,
        max,
        count,
        value: 0,
        oneBreak,
        weak_state: 1,
        start_ms: ms,
        end_ms: ms + record.breakMs,
        finish_ms: ms + record.breakMs + record.endMs,
        last_tick_ms: ms,
        next_ms: Math.min(ms + 1000, ms + record.breakMs),
    }
}
function lockPercent(c, id) {
    const entry = c.state.combat.serverBreakLocks?.[id],
        generation = c.state.combat.enemyActivations?.[combatEnemyRoot(id)]?.generation
    return entry?.generation === generation ? entry.percent : 0
}
function nextPoints(c, id, previous, delta, force) {
    const before = previous.value ?? 0,
        requested = Math.max(0, Math.min(previous.max, F(before + delta))),
        floor = F(previous.max * F(lockPercent(c, id) / 10000))
    if (!force && delta < 0 && floor > 0) return before > floor ? Math.max(requested, floor) : before
    return requested
}
const delayIds = new Set(delayPolicy.elementIds)
function clientMonster(state, id, generation) {
    const lease = readDraftField(state, 'worldObjectAoi')
    const actor = lease?.agents?.[id]
    return (
        actor?.active &&
        actor.client_monster &&
        lease.scene?.runtime_epoch === state.combat.runtimeEpoch &&
        actor.source_key.startsWith('enemy:' + generation + ':')
    )
}

// Only mark an admitted live effect. The ordinary element journal owns its
// lifetime, including removal and the replacement of a borrowed battle draft.
export function markBreakDelay(c, e) {
    if (
        e.op !== 1 ||
        !delayIds.has(e.buff.cfg_id) ||
        !c.combatSessionId ||
        c.state.sharedTeamRun ||
        c.state.combat.npcDuel
    )
        return
    const generation = c.state.combat.enemyActivations?.[combatEnemyRoot(e.tar_id)]?.generation
    if (
        generation &&
        clientMonster(c.state, e.tar_id, generation) &&
        combatEnemyReportIsCurrent(c.state, e.tar_id, e.verify_info?.op_time ?? c.arena_now_ms)
    ) {
        e.delay_scope = combatSessionScope(c)
        e.delay_generation = generation
    }
}
function blocker(c, id, record, uid) {
    if (!c.combatSessionId || !clientMonster(c.state, id, record.generation)) return
    const scope = combatSessionScope(c)
    const matches = (row) =>
        row?.tar_id === id && row.delay_generation === record.generation && row.delay_scope === scope
    if (uid) return matches(effectRecord(c.state.combat, uid))
    return effectValues(c.state.combat, {}).rows.find(matches)
}
// A live pending effect needs no periodic write. Recheck the journal only
// when the remembered UID disappears, the lease ends or this actor retires.
function heldByEffect(state, record) {
    const { uid, scope, target } = record.pending
    const row = effectRecord(state.combat, uid)
    return (
        row?.tar_id === target &&
        row.delay_scope === scope &&
        readDraftField(state, 'worldObjectAoi')?.connection_hash === scope &&
        row.delay_generation === record.generation &&
        clientMonster(state, target, record.generation) &&
        current(state, target, record)
    )
}
function reconcilePending(c, id, record) {
    const delay = blocker(c, id, record)
    if (!delay) finishPending(c, id, record)
    else if (record.pending.uid !== delay.uniqueId)
        saveRecord(c, id, { ...record, pending: { ...record.pending, uid: delay.uniqueId } })
}
function finishPending(c, id, record) {
    const { pending, ...base } = record
    const next = enterBreaking(c, id, base, c.arena_now_ms, pending.oneBreak)
    saveRecord(c, id, next)
    if (recordEnemyBreak(c.tables, c.state, id, { ...base, value: pending.before }, next))
        notifyEnemyBreakAchievements(c)
    publish(c, id, next, 1, 0, c.arena_now_ms, next.oneBreak, next.attacker)
}
export function confirmWeakState(c, r) {
    const id = r.guid
    ensure(
        id && id !== '0' && typeof r.enter === 'boolean',
        'Missing weak state confirmation',
        ErrorCode.InvalidArgument,
    )
    const record = c.state.combat?.serverBreaks?.[id]
    // Removals can precede this ordered acknowledgement.
    if (
        !record?.pending ||
        !current(c.state, id, record) ||
        !clientMonster(c.state, id, record.generation) ||
        record.pending.scope !== combatSessionScope(c)
    )
        return
    if (!r.enter) {
        ensure(r.element_uid && r.element_uid !== '0', 'Missing delay element', ErrorCode.InvalidArgument)
        if (!blocker(c, id, record, r.element_uid) || record.pending.confirmed === r.element_uid) return
        saveRecord(c, id, { ...record, pending: { ...record.pending, confirmed: r.element_uid } })
    } else if (!blocker(c, id, record)) finishPending(c, id, record)
}
function changePoints(c, id, previous, delta, force, attacker, oneBreak = false, littleMs = 0) {
    if (previous.pending) return
    const ms = c.arena_now_ms,
        before = previous.value ?? 0,
        value = nextPoints(c, id, previous, delta, force)
    let record = { ...previous, value, attacker, last_tick_ms: ms }
    if (delta < 0) record.last_damage_ms = ms
    if (value <= 0 && ![1, 2].includes(record.weak_state)) {
        const delay = before > 0 && blocker(c, id, record)
        if (delay) {
            record.weak_state = 5
            record.pending = { scope: delay.delay_scope, uid: delay.uniqueId, target: id, before, oneBreak }
            record.next_ms = ms + 1000
        } else record = enterBreaking(c, id, record, ms, oneBreak)
    } else if (record.weak_state === 0) {
        // Select the final state before emitting 10797. The first accepted
        // pair hit opens this interval once; subsequent hits retain its end.
        if (oneBreak && !force && littleMs > 0 && consumeJointStrikeHit(c, id, attacker)) {
            record.weak_state = 3
            record.oneBreak = true
            record.start_ms = ms
            record.end_ms = ms + littleMs
            record.finish_ms = record.end_ms + record.endMs
            record.next_ms = record.end_ms
        } else record.next_ms = Math.max(ms + 1000, record.last_damage_ms + record.delayMs + 1)
    }
    saveRecord(c, id, record)
    if (recordEnemyBreak(c.tables, c.state, id, previous, record)) notifyEnemyBreakAchievements(c)
    if (before !== value || record.weak_state !== previous.weak_state)
        publish(c, id, record, record.weak_state, Math.trunc(record.value), ms, oneBreak, attacker)
    observeJointStrikePoints(c, id, previous, record)
}
export function observeServerBreakElement(c, e, previous) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return
    const battle = c.state.combat,
        id = String(e.uniqueId),
        prior = damageRecord(battle, id),
        cfg = e.buff?.cfg_id ?? prior?.config_id ?? previous?.buff?.cfg_id,
        config = configFor(cfg)
    if (e.op === 2 && previous?.delay_scope) {
        const waiting = battle.serverBreaks?.[e.tar_id]
        if (waiting?.pending?.uid === id && current(c.state, e.tar_id, waiting)) reconcilePending(c, e.tar_id, waiting)
    }
    if (config?.canBreak === false) c.unrestrictedElements = undefined
    if (config?.family === 'ConfigTSpecialElementParams' && [1, 2].includes(e.op)) {
        // Native setter is last-write; reset writes0 instead of restoring an
        // older still-active percentage. CannotBreak counters remain per UID.
        battle.serverBreakLocks = {
            ...battle.serverBreakLocks,
            [e.tar_id]: {
                generation: battle.enemyActivations?.[combatEnemyRoot(e.tar_id)]?.generation,
                percent: e.op === 1 ? config.lockBreakPercent : 0,
            },
        }
    }
    if (e.op === 2 && prior) {
        const ended = endDamageRecord(prior, c.now)
        if (!writeDamageRecord(battle, id, ended)) writableRecordMap(c, 'breakDamageElements').map[id] = ended
        return
    }
    if (![1, 7, 10].includes(e.op)) return
    if (config?.family?.includes('DamageElementParams')) {
        // Keep a compact ended-element journal: Add/Free can precede Hurt in
        // the same flush. A freed effect is never re-executed as an Add.
        const buff = e.buff,
            snapshot = {}
        if (config.snapshot)
            for (const uuid of new Set([buff.attacker_id, e.tar_id, buff.source_id])) {
                if (!uuid || uuid === '0') continue
                const actor = breakActor(c, uuid)
                if (actor)
                    snapshot[uuid] = {
                        ...actor,
                        changes: structuredClone(battle.entities[uuid]?.break_properties ?? {}),
                    }
            }
        saveJournalEntry(
            c,
            'breakDamageElements',
            id,
            ownDamageRecord({
                config_id: cfg,
                target: e.tar_id,
                attacker: buff.attacker_id,
                source: buff.source_id,
                // Distinct native creators prove spawned damage whose final
                // attacker/source may both resolve to the owning hero.
                ...(buff.creator_id &&
                buff.creator_id !== '0' &&
                buff.creator_id !== buff.attacker_id &&
                buff.creator_id !== buff.source_id
                    ? { creator: buff.creator_id }
                    : {}),
                skill: buff.from_params ?? 0,
                source_param: buff.source_behavior_id,
                ...(c.combatSessionId ? { source_scope: combatSessionScope(c) } : {}),
                begin_time: buff.begin_time,
                ...(e.verify_info?.op_time && BigInt(e.verify_info.op_time) > 0n
                    ? { report_time: e.verify_info.op_time }
                    : {}),
                snapshot,
                generation: battle.enemyActivations?.[combatEnemyRoot(e.tar_id)]?.generation,
            }),
        )
        return
    }
    if (e.op !== 1) return
    if (model.effects.some((row) => row.elementId === cfg)) return observeProfileBreakElement(c, e)
    if (config?.family !== 'ConfigTChangeBreakParams') {
        if (catalogue.conflicts[cfg]) diagnostic('ambiguous-element-config', cfg)
        return
    }
    const target = e.tar_id,
        record = breakRecord(c, target),
        time = e.verify_info?.op_time,
        key = JSON.stringify([battle.runtimeEpoch, record?.generation, target, id])
    if (!record || !time || !combatEnemyReportIsCurrent(c.state, target, time) || battle.serverBreakReceipts?.[key])
        return
    const formula = config.baseIntParams?.[1],
        parameters = config.functionParams,
        expression = c.tables.find('element_formula', formula)?.functionOutput
    if (
        !parameters?.length ||
        config.isLasting ||
        ![5, 10003].includes(formula) ||
        (formula === 5 ? expression !== 'A' : expression !== 'target.WEAKNESS_POINT_MAX[0]*A/10000')
    ) {
        diagnostic('unavailable-change-break-formula', cfg)
        return
    }
    // ChangeBreak BeforeExecute: guaranteed for G=10000, otherwise native
    // random acceptance. No missing parameter is silently promoted to100%.
    if (!Number.isFinite(parameters[6])) return diagnostic('missing-break-probability', cfg)
    battle.serverBreakReceipts = { ...battle.serverBreakReceipts }
    boundedSet(battle.serverBreakReceipts, key, { element_id: cfg, time: c.now }, 256)
    if (parameters[6] < 10000 && c.randomInt(10000) > parameters[6]) return
    const delta = formula === 5 ? F(parameters[0]) : F(F(record.max * parameters[0]) / 10000)
    changePoints(c, target, record, delta, config.forceChange, e.buff.attacker_id)
}
export function serverBreakDue(state, ms) {
    return (
        jointStrikeDue(state, ms) ||
        breakCombineDue(state, ms) ||
        Object.values(state.combat?.serverBreaks ?? {}).some(
            (r) => ms >= r.next_ms && (!r.pending || !heldByEffect(state, r)),
        )
    )
}
export function holdServerBreakUntil(c, id, ms, generation) {
    const record = c.state.combat?.serverBreaks?.[id]
    if (
        !record ||
        (generation !== undefined && record.generation !== generation) ||
        ![1, 3].includes(record.weak_state)
    )
        return
    const elapsed = Math.max(0, ms - record.last_tick_ms),
        next = { ...record, last_tick_ms: ms, next_ms: ms, last_damage_ms: record.last_damage_ms + elapsed }
    for (const key of ['start_ms', 'end_ms', 'finish_ms']) if (record[key] !== undefined) next[key] += elapsed
    saveRecord(c, id, next)
}
function projected(record, ms) {
    if (record.pending) return { value: 0, state: 5 }
    if ([1, 2].includes(record.weak_state)) {
        if (ms >= record.finish_ms) return { value: record.max, state: 0 }
        if (ms >= record.end_ms) return { value: record.max, state: 2 }
        return { value: F(record.max * Math.min(1, (ms - record.start_ms) / record.breakMs)), state: 1 }
    }
    if ([3, 4].includes(record.weak_state))
        return { value: record.value, state: ms >= record.finish_ms ? 0 : ms >= record.end_ms ? 4 : 3 }
    const from = Math.max(record.last_tick_ms, record.last_damage_ms + record.delayMs),
        amount = F(F(record.recoverRate * F(Math.max(0, ms - from) / 1000)) * record.max)
    return { value: Math.max(0, Math.min(record.max, F(record.value + amount))), state: 0 }
}
// Hydrate native initialization/reconnect from the same authoritative record.
// Reading a snapshot never replays an element or establishes a kill fact.
export function serverBreakSnapshot(c, id) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return null
    const record = breakRecord(c, id)
    if (!record || (record.pending && !heldByEffect(c.state, record))) return null
    const ms = c.arena_now_ms ?? c.now * 1000,
        value =
            c.state.world.pause?.operate || isBreakCombineHeld(c.state, id)
                ? { value: record.value, state: record.weak_state }
                : projected(record, ms)
    return {
        val: Math.trunc(value.value),
        max_val: record.max,
        weak_state: value.state,
        chg_time_p: String(ms),
        weak_break_times: record.count ?? 0,
    }
}
export function tickServerBreaks(c, force = false) {
    tickJointStrikes(c)
    tickBreakCombines(c)
    const battle = c.state.combat,
        records = battle && readDraftField(battle, 'serverBreaks')
    if (!records) return
    const ms = c.arena_now_ms
    // Borrow the published rows until the first due timer. Only one map per
    // transaction is detached, even when many enemies recover together.
    let timers
    for (const id in records) {
        if (!Object.hasOwn(records, id)) continue
        const record = records[id]
        if ((!force && ms < record.next_ms) || (record.pending && heldByEffect(c.state, record))) continue
        timers ??= writableRecordMap(c, 'serverBreaks').map
        if (!current(c.state, id, record)) {
            delete timers[id]
            continue
        }
        if (c.state.world.pause?.operate || (isBreakCombineHeld(c.state, id) && [1, 3].includes(record.weak_state))) {
            const elapsed = Math.max(0, ms - record.last_tick_ms),
                shifted = {
                    ...record,
                    last_tick_ms: ms,
                    next_ms: ms + 1000,
                    last_damage_ms: record.last_damage_ms + elapsed,
                }
            for (const key of ['start_ms', 'end_ms', 'finish_ms'])
                if (record[key] !== undefined) shifted[key] += elapsed
            timers[id] = shifted
            continue
        }
        if (record.pending) {
            reconcilePending(c, id, record)
            continue
        }
        const view = projected(record, ms),
            ending = record.weak_state === 3 ? 4 : 2
        if ([1, 3].includes(record.weak_state) && view.state !== record.weak_state)
            publish(c, id, record, ending, Math.trunc(view.value), ms)
        if (view.state !== ending || record.weak_state !== (ending === 2 ? 1 : 3))
            publish(c, id, record, view.state, Math.trunc(view.value), ms)
        if (view.state === 0 && view.value === record.max) delete timers[id]
        else
            timers[id] = {
                ...record,
                value: view.value,
                weak_state: view.state,
                last_tick_ms: ms,
                next_ms: [2, 4].includes(view.state)
                    ? record.finish_ms
                    : [1, 3].includes(view.state)
                      ? Math.min(ms + 1000, record.end_ms)
                      : ms + 1000,
            }
    }
}
