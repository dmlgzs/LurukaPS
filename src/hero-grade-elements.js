import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { heroGradeEffects, heroGradeElementIds } from './hero-grade.js'
import { temporaryHeroes, readFormationManager } from './trial-actors.js'
import policy from '../configs/hero-grade-element-policy.json' with { type: 'json' }
import resources from '../configs/hero-grade-elements.json' with { type: 'json' }
import { observeArtifactSource } from './source-diagnostics.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'

observeArtifactSource('hero-grade-elements', resources)
ensure(
    policy.version === 2 &&
        policy.transport === '9204' &&
        policy.queryReason === 0 &&
        policy.enterReason === 2 &&
        policy.verifySourceType === 8 &&
        policy.verifySourceId === 15 &&
        policy.elementGuid === 'native-zero' &&
        policy.officially_verified === false,
    'Hero grade element policy unavailable',
    ErrorCode.GameConfig,
)
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const uid = (v) => typeof v === 'string' && /^[1-9][0-9]{0,19}$/.test(v) && BigInt(v) <= 0xffffffffffffffffn
const maximum = 0x1ffffff

function requireCurrentRoot(id) {
    const row = resources.elements?.[id]
    ensure(
        resources.schema === 1 && object(resources.elements),
        'Malformed hero grade resource catalogue',
        ErrorCode.GameConfig,
    )
    ensure(row, 'Hero grade element resource metadata unavailable', ErrorCode.FunctionClosed)
    ensure(
        row.id === id &&
            row.local_id === '0' &&
            row.asset === `Assets/ResourcesAssets/Config/Battle/Element/Assets/ast_${id}.asset` &&
            typeof row.type === 'string' &&
            row.type.startsWith('Azur.Core.MMap.Config') &&
            typeof row.snapshot === 'boolean' &&
            typeof row.isLasting === 'boolean',
        'Malformed hero grade resource identity',
        ErrorCode.GameConfig,
    )
}

function projection(c, selected) {
    const known = new Map(
            [
                ...readDraftField(readDraftBranch(c.state.player, 'heros_info'), 'heros'),
                ...temporaryHeroes(c.state),
            ].map((hero) => [hero.guid, hero]),
        ),
        ids = new Set(),
        regular = readDraftField(c.state.player, 'group_mgrs').find((manager) => manager.type === 1),
        active = readFormationManager(c.state)
    // Official11904 preview requests also restore the permanent party's grade
    // roots. Keep admitted temporary-party grades supported by the current tables.
    for (const manager of new Set([regular, active])) {
        const group = manager?.groups.find((row) => row.id === manager.cur_group)
        for (const slot of group?.heros ?? []) {
            if (!slot.hero_id || slot.hero_id === '0') continue
            ensure(known.has(slot.hero_id), 'Grade element formation hero is unavailable', ErrorCode.HeroNotExist)
            ids.add(slot.hero_id)
        }
    }
    const temporary = new Set(temporaryHeroes(c.state).map((hero) => hero.guid))
    for (const id of selected) if (temporary.has(id)) ids.add(id)
    const elements = [],
        desired = new Map()
    for (const id of ids) {
        const configs = heroGradeEffects(known.get(id)).elements
        ensure(configs.length <= 64, 'Hero grade element binding capacity exceeded', ErrorCode.FunctionClosed)
        desired.set(id, new Set(configs))
        for (const config of configs) {
            requireCurrentRoot(config)
            elements.push({
                element_guid: '0',
                element_conf_id: config,
                attacker_id: id,
                executor_id: id,
                source_id: '0',
                creator_id: '0',
                skill_id: 0,
                number_layers: 1,
                verify_source_type: policy.verifySourceType,
                verify_source_id: policy.verifySourceId,
            })
        }
    }
    return { known, desired, elements }
}

function removeObsolete(c, battle, view) {
    const saved = battle.hero_grade_elements,
        removed = new Map(),
        roots = new Set(),
        scopes = new Map()
    const remove = (actor, id, config) => {
        ensure(uid(actor) && uid(id), 'Malformed grade element removal identity', ErrorCode.GameConfig)
        const key = actor + ':' + id
        removed.set(key, { element_guid: id, element_conf_id: config ?? 0, executor_id: actor, number_layers: 0 })
        roots.add(id)
        scopes.set(id, actor)
    }
    if (saved !== undefined) {
        ensure(
            saved?.version === 1 && object(saved.heroes) && Object.keys(saved.heroes).length <= 256,
            'Saved hero grade element state is malformed',
            ErrorCode.GameConfig,
        )
        const sequence = c.state.heroGradeElementSequence ?? 0,
            allocated = new Set()
        ensure(
            Number.isSafeInteger(sequence) && sequence >= 0 && sequence <= maximum,
            'Invalid legacy grade element sequence',
            ErrorCode.GameConfig,
        )
        for (const [actor, rows] of Object.entries(saved.heroes)) {
            ensure(
                uid(actor) &&
                    (view.known.has(actor) || (BigInt(actor) & 0xffffffffn) === BigInt(c.id)) &&
                    Array.isArray(rows) &&
                    rows.length <= 64,
                'Malformed legacy grade actor binding',
                ErrorCode.GameConfig,
            )
            for (const row of rows) {
                ensure(
                    uid(row.uid) && Number.isSafeInteger(row.config_id) && row.config_id > 0 && !allocated.has(row.uid),
                    'Malformed legacy grade element binding',
                    ErrorCode.GameConfig,
                )
                const bits = BigInt(row.uid),
                    index = (bits >> 32n) & BigInt(maximum)
                ensure(
                    bits >> 57n === 0x3en &&
                        (bits & 0xffffffffn) === BigInt(c.id) &&
                        index > 0n &&
                        index <= BigInt(sequence),
                    'Saved hero grade element allocation is inconsistent',
                    ErrorCode.GameConfig,
                )
                allocated.add(row.uid)
                remove(actor, row.uid, row.config_id)
            }
        }
    }
    for (const [id, row] of Object.entries(battle.elements)) {
        const actor = row.tar_id,
            hero = view.known.get(actor),
            buff = row.buff
        if (!hero || String(buff?.executor_id ?? actor) !== actor || String(buff?.attacker_id ?? '0') !== actor)
            continue
        const legacy =
            row.verify_info?.source_type === 6 &&
            String(row.verify_info.source_id ?? '0') === '6' &&
            String(buff?.creator_id ?? '0') === actor &&
            heroGradeElementIds(hero.conf_id).has(buff?.cfg_id)
        const native = row.verify_info?.source_type === policy.verifySourceType && resources.elements?.[buff?.cfg_id]
        if (legacy || (native && !view.desired.get(actor)?.has(buff.cfg_id)))
            remove(actor, row.uniqueId ?? id, buff.cfg_id)
    }
    const children = new Map()
    for (const [id, row] of Object.entries(battle.elements)) {
        if (!row.parentUniqueId || row.parentUniqueId === '0') continue
        if (!children.has(row.parentUniqueId)) children.set(row.parentUniqueId, [])
        children.get(row.parentUniqueId).push({ id: row.uniqueId ?? id, row })
    }
    const queue = [...roots]
    for (let at = 0; at < queue.length; at++) {
        const parent = queue[at]
        for (const child of children.get(parent) ?? []) {
            if (roots.has(child.id) || child.row.tar_id !== scopes.get(parent)) continue
            remove(child.row.tar_id, child.id, child.row.buff?.cfg_id)
            queue.push(child.id)
        }
    }
    if (roots.size)
        battle.elements = Object.fromEntries(
            Object.entries(battle.elements).filter(([id, row]) => !roots.has(row.uniqueId ?? id)),
        )
    if (saved !== undefined) delete battle.hero_grade_elements
    return [...removed.values()]
}

export function refreshHeroGradeElements(c, selected, battle) {
    const view = projection(c, selected),
        del_elements = removeObsolete(c, battle, view)
    // No11904 ACK,11113 replay or10706/op10 injection:9204 is the current
    // locally controlled AND background-hero execution/cache contract.
    for (const id of selected)
        c.push('CSProtoElementSync', {
            add_elements: view.elements,
            del_elements,
            force_flush_agent: id,
            reason: policy.queryReason,
        })
}

export function prepareHeroGradeScene(c) {
    const view = projection(c, new Set())
    if (!view.elements.length && c.state.combat?.hero_grade_elements === undefined) return
    const battle = c.state.combat?.map_id === c.state.world.map_id ? c.state.combat : { elements: {} },
        del_elements = removeObsolete(c, battle, view)
    // EnterMap is deliberately queued until OnHeroAddPlayer; normal11904
    // responses use reason0 and apply immediately when the actor exists.
    c.push('CSProtoElementSync', {
        add_elements: view.elements,
        del_elements,
        force_flush_agent: '0',
        reason: policy.enterReason,
    })
}
