import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const F = Math.fround,
    resetForce = -100000,
    integerHp = (value) => {
        ensure(
            Number.isFinite(value) && value >= -0x80000000 && value < 0x80000000,
            'Spawn HP is outside the current native integer range',
            ErrorCode.GameConfig,
        )
        return Math.max(0, Math.trunc(value))
    }

function forceZeroIsOmitted(config) {
    const ratio = config?.isCalRatio === 1 ? 10000 : config?.isCalRatio === 2 ? 1000 : 1
    let value = 0
    const lower = config?.useMininumValue ? F(F(config.minimumValue) / ratio) : 0,
        upper = config?.useMaximumValue ? F(F(config.maximumValue) / ratio) : 0
    if (value < lower) value = lower
    else if (value > upper) value = upper
    return value === 0
}
export function initialSpawnForceModes(tables, info, snapshot) {
    if (info.summon_type === 3) return {}
    const definitions = new Map(tables.get('battle_info').map((row) => [row.attrVal, row])),
        modes = {}
    for (const row of snapshot) {
        const force = row.attr_values.find((entry) => (entry.attr_type ?? 0) === 6)
        if (!force) continue
        const value = F(force.value ?? 0)
        if (value === resetForce) modes[row.attrId] = false
        else if (value !== 0) modes[row.attrId] = true
        else if (forceZeroIsOmitted(definitions.get(row.attrId))) modes[row.attrId] = false
        // Otherwise the wire lacks enough information to distinguish a
        // clamped forced zero. Preserve the input,do not invent its flag.
    }
    return modes
}
export function spawnAttributesForWire(record) {
    return (record.reported_attributes ?? []).map((row) => ({
        ...structuredClone(row),
        attr_values: row.attr_values.map((entry) => ({
            ...entry,
            ...((entry.attr_type ?? 0) === 6 && record.property_force_modes?.[row.attrId] === false
                ? { value: resetForce }
                : {}),
        })),
    }))
}

function maximum(tables, rows, forceActive) {
    const config = tables.get('battle_info').find((row) => row.attrVal === 5),
        row = rows.find((value) => value.attrId === 5),
        components = new Map()
    ensure(config?.attrVal === 5, 'Current maximum HP property definition is unavailable', ErrorCode.GameConfig)
    for (const entry of row?.attr_values ?? [])
        if ((entry.attr_tag ?? 0) === 0 || ![3, 4, 5].includes(entry.attr_type ?? 0))
            components.set(entry.attr_type ?? 0, F(entry.value ?? 0))
    const get = (kind) => components.get(kind) ?? 0,
        base = F(F(get(0) * F(1 + get(2))) + get(1)),
        raw = forceActive ? get(6) : F(F(F(get(3) + base) * F(1 + get(5))) + get(4)),
        ratio = config.isCalRatio === 1 ? 10000 : config.isCalRatio === 2 ? 1000 : 1
    // Current GetPropertyValue(false,null) does not normalize its result;
    // configured clamp bounds still use the table ratio. HP then conv.i4.
    let value = raw
    const lower = config.useMininumValue ? F(F(config.minimumValue) / ratio) : raw,
        upper = config.useMaximumValue ? F(F(config.maximumValue) / ratio) : raw
    if (value < lower) value = lower
    else if (value > upper) value = upper
    return { value: integerHp(F(value)), force: get(6), config }
}

export function initialSpawnVitals(tables, info, snapshot, forceModes) {
    if (info.summon_type === 3) return undefined // Independent0600e234 clones its parent;this is not a complete capture.
    if ([1, 5].includes(info.summon_type)) {
        const phases = tables.find('enemy', info.config_id)?.hpIndex
        if (Array.isArray(phases) ? phases.length : String(phases ?? '').length) return undefined
    }
    const hp = snapshot.find((row) => row.attrId === 5),
        force = hp?.attr_values.find((row) => (row.attr_type ?? 0) === 6)
    // The actual full exporter always includes component6 in a nonzero row.
    // Missing HP or incomplete captures do not justify inventing current HP.
    if (!hp || !force) return undefined
    if (typeof forceModes[5] !== 'boolean') return undefined
    // OnReset has isForce=false/forceValue0. Since the exporter omits an
    // effective zero row,HP5 force0 in a present unclamped capture is inactive.
    // A later explicit dynamic component6=0 is genuinely forced zero.
    const forceActive = forceModes[5],
        max = maximum(tables, snapshot, forceActive).value
    if (max <= 0) return undefined
    return {
        version: 1,
        source: 'current-creation-property-snapshot',
        hp: max,
        max_hp: max,
        alive_state: 0,
        force_active: forceActive,
    }
}
export function cloneIndependentSpawnProperties(tables, parent) {
    // InitIndependentData0600e234 clones BattlePropertyData through0600b167/
    // 0600b19b,then SetHp(parent.HP5.baseValue,true). It does not import the
    // independent sender's attrButeInfos or copy the parent's current HP.
    // Canonical summons need their numerical source;owned actors need the
    // current module conversion plus this run's accumulated dynamic reports.
    // Bullets and pre-existing partial records still need their own source.
    if (
        (!parent?.vitals && parent?.property_source !== 'current-owned-attribute-modules') ||
        !parent.reported_attributes
    )
        return undefined
    const snapshot = structuredClone(parent.reported_attributes),
        forceModes = structuredClone(parent.property_force_modes ?? {}),
        row = snapshot.find((entry) => entry.attrId === 5)
    if (!row || typeof forceModes[5] !== 'boolean') return undefined
    const components = new Map(row.attr_values.map((entry) => [entry.attr_type ?? 0, F(entry.value ?? 0)])),
        base = F(F((components.get(0) ?? 0) * F(1 + (components.get(2) ?? 0))) + (components.get(1) ?? 0))
    // SetHp preserves fractional floats,whereas the recovered damage report
    // carries integer changes. Do not silently truncate that separate state
    // or pretend that its numerical authority has already been recovered.
    if (!Number.isInteger(base) || base <= 0 || base >= 0x80000000) return undefined
    return {
        reported_attributes: snapshot,
        property_force_modes: forceModes,
        vitals: {
            version: 1,
            source: 'current-parent-property-clone',
            parent_id: parent.unit_id,
            hp: base,
            max_hp: maximum(tables, snapshot, forceModes[5]).value,
            alive_state: 0,
            force_active: forceModes[5],
        },
    }
}
export function refreshSpawnMaximum(tables, record, patch) {
    const modes = { ...record.property_force_modes }
    for (const row of patch)
        for (const entry of row.attr_values ?? [])
            if ((entry.attr_type ?? 0) === 6) modes[row.attrId] = F(entry.value ?? 0) !== resetForce
    record.property_force_modes = modes
    if (!record.vitals) return
    const active = modes[5] ?? record.vitals.force_active
    const max = maximum(tables, record.reported_attributes ?? [], active).value
    // Current ChangeProperty emits the max-change event but does not SetHp.
    // Do not heal/rescale on a property packet. Damage applies current bounds.
    record.vitals = { ...record.vitals, max_hp: max, force_active: active }
}
export function validateSpawnVitals(value) {
    if (value === undefined) return
    ensure(
        value &&
            value.version === 1 &&
            (value.source === 'current-creation-property-snapshot' ||
                (value.source === 'current-parent-property-clone' &&
                    typeof value.parent_id === 'string' &&
                    /^[1-9]\d*$/.test(value.parent_id) &&
                    BigInt(value.parent_id) < 1n << 64n)) &&
            Number.isSafeInteger(value.hp) &&
            value.hp >= 0 &&
            value.hp < 0x80000000 &&
            Number.isSafeInteger(value.max_hp) &&
            value.max_hp >= 0 &&
            value.max_hp < 0x80000000 &&
            [0, 1].includes(value.alive_state) &&
            (value.alive_state !== 1 || value.hp === 0) &&
            typeof value.force_active === 'boolean',
        'Saved spawned actor HP state is malformed',
        ErrorCode.GameConfig,
    )
}
export function applySpawnHp(record, delta) {
    if (delta === undefined) return null
    ensure(record.vitals, 'Spawned HP snapshot is unavailable', ErrorCode.FunctionClosed)
    const previous = record.vitals,
        hp = previous.alive_state === 1 ? 0 : integerHp(F(previous.hp + delta)),
        died = previous.alive_state !== 1 && previous.hp > 0 && hp === 0
    record.vitals = { ...previous, hp, alive_state: hp > 0 ? 0 : 1 }
    return { died, value: { uuid: record.unit_id, hp, alive_state: record.vitals.alive_state, reason: 0 } }
}
