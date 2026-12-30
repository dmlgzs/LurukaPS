#!/usr/bin/env node
// 深渊 LOCAL 配置生成器：从当前客户端配置表重新生成
//   configs/abyss-routes.json   （可达层的副本场景/入口/战斗对象路由）
//   configs/abyss-elements.json（abbys_buff 实际引用的元素资源目录）
//
// 这两个文件都是 LOCAL 配置产物，不是官方后台数据：
//   · 路由只覆盖 abbys_mode.level 与 abbys_time.level 引用到的层；abbys_level 里
//     退役赛季的旧行不可达，不生成路由。
//   · 场景选择先按 difficultIndex 的对象全集过滤，再按 dungeon.enemy 完整怪物
//     名册打分；同分时取最小场景号为规范值，并把同分场景登记为等价备选。
//   · 元素目录从当前客户端元素清单（npc-arena-elements.json）取真实类型、
//     snapshot/isLasting、资源路径与 local_id，不手写。
//
// 用法：
//   node scripts/abyss-configs.js --check
//   node scripts/abyss-configs.js --apply
//   node scripts/abyss-configs.js --selftest
//   node scripts/abyss-configs.js --tables "E:\蓝色星源\_运行环境\配置表\Tables"
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { abyssReachableDungeons } from '../src/abyss-catalog.js'

const CONFIG = configuration()
const PROJECT_ROOT = path.resolve(CONFIG.base, '../..')
const ROUTES_FILE = path.join(CONFIG.base, 'configs/abyss-routes.json')
const ELEMENTS_FILE = path.join(CONFIG.base, 'configs/abyss-elements.json')
const ARENA_FILE = path.join(CONFIG.base, 'configs/npc-arena-elements.json')
const BASIS =
    'Current scene victory and complete dungeon roster match; scaling overrides constrain matching object IDs. Scene choice follows explicit local layout policy.'
const TODO =
    'Dungeon-to-scene foreign key and generic/scene counter precedence are server-owned. Routing/layout and current-scene counter normalization are local policies, not recovered official rules.'

const fail = (message) => {
    throw Error(message)
}
const lines = (value) => String(value ?? '').split('|').filter(Boolean)
const ids = (value) => lines(value).map(Number)
const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const sha256Text = (text) => crypto.createHash('sha256').update(text).digest('hex')
const clientLabel = (version) => String(version ?? '').match(/^\d+\.\d+\.\d+/)?.[0] ?? String(version ?? '')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback)

function tableFile(tables, name) {
    return path.join(tables.dir, name + '.json')
}
function hasTable(tables, name) {
    return fs.existsSync(tableFile(tables, name))
}
function packageVersion(tables) {
    const index = readJson(path.join(tables.dir, 'tables_index.json'), {})
    const version = index.packageVersions?.raw_base_package
    if (typeof version !== 'string' || !/^\d+$/.test(version)) fail('配置表缺少 packageVersions.raw_base_package')
    return version
}

function dungeonRoster(dungeon) {
    const roster = new Map()
    for (const part of lines(dungeon.enemy)) {
        const [id, count, ...extra] = part.split('#').map(Number)
        if (extra.length || !Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(count) || count <= 0)
            fail(`副本 ${dungeon.id} 的怪物名册格式非法`)
        roster.set(id, (roster.get(id) ?? 0) + count)
    }
    return roster
}
function sceneRoster(tables, rows, objectIds) {
    const byId = new Map(rows.map((row) => [row.id, row])),
        roster = new Map()
    for (const id of objectIds) {
        const row = byId.get(id)
        if (!row) fail(`场景缺少战斗对象 ${id}`)
        const packs = lines(tables.find('world_enemy_group', row.expandId)?.enemyList).map(Number)
        if (!packs.length) fail(`战斗对象 ${id} 的怪物组为空`)
        for (const packId of packs) {
            const pack = tables.find('enemy_pack', packId)
            if (!pack?.enemyId) fail(`怪物包 ${packId} 不存在`)
            roster.set(pack.enemyId, (roster.get(pack.enemyId) ?? 0) + 1)
        }
    }
    return roster
}
function rosterScore(expected, actual) {
    let score = 0
    for (const [id, count] of expected) score += Math.min(count, actual.get(id) ?? 0)
    return score
}
function rosterEqual(expected, actual) {
    return (
        expected.size === actual.size &&
        [...expected].every(([id, count]) => actual.get(id) === count)
    )
}
function entryPoint(tables, cityId) {
    const points = tables.get('world_borthpos').filter((row) => row.cityId === cityId && row.mainPoint === 1)
    if (points.length !== 1) fail(`场景 ${cityId} 的主入口不是唯一 ${points.length}`)
    return points[0].id
}

// Mirrors the runtime contract in src/abyss-battle-config.js so a candidate is
// rejected before it is written, not only when a room is entered.
function validateRoute(tables, route, dungeon, rows) {
    const scene = tables.find('dungeon_scene', route.map_id),
        battle = route.object_ids.map((id) => rows.find((row) => row.id === id)),
        generic = String(dungeon.victoryCondition).split('#').map(Number),
        victory = String(scene?.victoryCondition).split('#').map(Number),
        markers = rows.filter((row) => row.spawnerId === 6021401)
    if (
        scene?.blueprintId !== 300307 ||
        markers.length !== 1 ||
        victory.length !== 5 ||
        victory[0] !== 2500 ||
        victory[1] !== 99016 ||
        victory[2] !== 0 ||
        victory[3] !== 0 ||
        victory[4] !== battle.length ||
        generic.length !== 5 ||
        generic.slice(0, 4).some((value, i) => value !== victory[i]) ||
        !Number.isSafeInteger(generic[4]) ||
        generic[4] <= 0 ||
        (generic[4] !== victory[4] && route.victory_policy !== 'current_scene_groups') ||
        new Set(route.object_ids).size !== battle.length
    )
        fail(`副本 ${dungeon.id} 的场景 ${route.map_id} 不满足战斗契约`)
    for (const row of battle) {
        const tags = String(row?.commonTag).split('|').map(Number)
        if (
            row?.cityId !== route.map_id ||
            tables.find('world_spawner', row.spawnerId)?.objectType !== 50 ||
            tags.length !== 1 ||
            ![2, 3, 4].includes(tags[0])
        )
            fail(`副本 ${dungeon.id} 的战斗对象 ${row?.id} 波次标签非法`)
    }
    if (!rosterEqual(dungeonRoster(dungeon), sceneRoster(tables, rows, route.object_ids)))
        fail(`副本 ${dungeon.id} 的场景 ${route.map_id} 怪物名册与副本不一致`)
    const scales = new Set()
    for (const text of lines(dungeon.difficultIndex)) {
        const [id, ...values] = text.split('#').map(Number)
        if (!route.object_ids.includes(id) || scales.has(id) || values.length % 2 || values.some((n) => !Number.isSafeInteger(n)))
            fail(`副本 ${dungeon.id} 的缩放配置非法`)
        scales.add(id)
    }
}

export function deriveRoute(tables, dungeonId, cities) {
    const dungeon = tables.find('dungeon', dungeonId)
    if (!dungeon) fail(`副本 ${dungeonId} 不存在`)
    const objectIds = [...new Set(lines(dungeon.difficultIndex).map((text) => Number(text.split('#')[0])))]
    if (!objectIds.length) fail(`副本 ${dungeonId} 没有 difficultIndex 对象`)
    const expected = dungeonRoster(dungeon),
        candidates = []
    for (const city of cities) {
        if (!hasTable(tables, 'worldmap_' + city.id)) continue
        const rows = tables.get('worldmap_' + city.id),
            present = new Set(rows.map((row) => row.id))
        if (!objectIds.every((id) => present.has(id))) continue
        let roster
        try {
            roster = sceneRoster(tables, rows, objectIds)
        } catch {
            continue
        }
        candidates.push({ city: city.id, score: rosterScore(expected, roster), rows })
    }
    candidates.sort((a, b) => b.score - a.score || a.city - b.city)
    const best = candidates[0]
    if (!best || best.score === 0) fail(`副本 ${dungeonId} 找不到匹配的深渊场景`)
    const top = candidates.filter((row) => row.score === best.score),
        map = top[0].city,
        route = {
            dungeon_id: dungeonId,
            map_id: map,
            point_id: entryPoint(tables, map),
            object_ids: objectIds,
            blueprint: 300307,
            basis: BASIS,
            policy: top.length > 1 ? 'canonical_equivalent_scene' : 'table_inference',
        }
    if (top.length > 1) route.equivalent_alternatives = top.map((row) => row.city).sort((a, b) => a - b)
    const scene = tables.find('dungeon_scene', map)
    if (String(dungeon.victoryCondition).split('#')[4] !== String(scene?.victoryCondition).split('#')[4]) {
        route.victory_policy = 'current_scene_groups'
        route.generic_victory = dungeon.victoryCondition
        route.scene_victory = scene.victoryCondition
    }
    validateRoute(tables, route, dungeon, best.rows)
    route.todo = TODO
    return route
}

export function deriveRoutes(tables) {
    const dungeons = abyssReachableDungeons(tables),
        cities = tables.get('world_city').filter((row) => row.type === 26).sort((a, b) => a.id - b.id),
        routed = new Set(),
        routes = []
    for (const id of dungeons) {
        const route = deriveRoute(tables, id, cities)
        if (routed.has(id)) fail(`副本 ${id} 重复`)
        routed.add(id)
        routes.push(route)
    }
    return { dungeons, routes }
}

export function deriveElements(tables, arena) {
    const required = new Set()
    for (const row of tables.get('abbys_buff'))
        for (const value of [row.buffid, row.monsterbuffid]) if (value) required.add(value)
    const elements = {}
    for (const id of [...required].sort((a, b) => a - b)) {
        const entry = arena.elements?.[id],
            config = entry?.config,
            source = entry?.sources?.[0],
            asset = `Assets/ResourcesAssets/Config/Battle/Element/Assets/ast_${id}.asset`
        if (!entry) fail(`元素 ${id} 不在客户端元素目录中`)
        if (
            typeof config?.type !== 'string' ||
            !/^Config[A-Za-z0-9]+ElementParams$/.test(config.type) ||
            typeof config.snapshot !== 'boolean' ||
            typeof config.isLasting !== 'boolean'
        )
            fail(`元素 ${id} 的类型或字段非法`)
        if (source?.asset !== asset || String(source.local_id) !== '0') fail(`元素 ${id} 的资源路径或 local_id 非法`)
        elements[id] = {
            id,
            type: 'Azur.Core.MMap.' + config.type,
            snapshot: config.snapshot,
            isLasting: config.isLasting,
            asset,
            local_id: '0',
        }
    }
    for (const [name, value] of [
        ['azurconfig', arena.sources?.azurconfig],
        ['vstring', arena.sources?.vstring],
    ])
        if (typeof value?.packageVersion !== 'string' || !/^[a-f0-9]{64}$/.test(value?.sha256 ?? ''))
            fail(`元素来源 ${name} 缺失或哈希非法`)
    if (!/^[a-f0-9]{64}$/.test(arena.schema_sha256 ?? '') || !/^[a-f0-9]{64}$/.test(arena.assembly_sha256 ?? ''))
        fail('元素来源 schema/assembly 哈希非法')
    return {
        schema: 1,
        clientVersion: clientLabel(CONFIG.version),
        source: {
            azurconfig: { ...arena.sources.azurconfig },
            vstring: { ...arena.sources.vstring },
            schemaSha256: arena.schema_sha256,
            assemblySha256: arena.assembly_sha256,
        },
        elements,
    }
}

export function deriveRoutesConfig(tables, previous) {
    const { routes } = deriveRoutes(tables),
        used = [...new Set(routes.flatMap((route) => [route.map_id, ...(route.equivalent_alternatives ?? [])]))].sort(
            (a, b) => a - b,
        ),
        names = [
            'abbys_level',
            'abbys_mode',
            'abbys_time',
            'dungeon',
            'dungeon_scene',
            'world_city',
            'world_borthpos',
            'world_enemy_group',
            'enemy_pack',
            'world_spawner',
            'world_blueprint',
            ...used.map((id) => 'worldmap_' + id),
        ],
        files = {}
    for (const name of names) {
        if (!hasTable(tables, name)) fail(`缺少配置表 ${name}`)
        files[name] = sha256File(tableFile(tables, name))
    }
    const source = { files, scope: 'current-entry-table-inference-explicit-local-layout-policy' }
    if (previous?.source?.graphPath) {
        source.graphPath = previous.source.graphPath
        source.graphSha256 = previous.source.graphSha256
        source.graphEvidence = 'retained-from-previous-config-no-current-graph-asset'
    }
    if (previous?.source?.previousRoutingPolicySha256)
        source.previousRoutingPolicySha256 = previous.source.previousRoutingPolicySha256
    else if (Array.isArray(previous?.routes)) source.previousRoutingPolicySha256 = sha256Text(JSON.stringify(previous.routes))
    return { version: packageVersion(tables), clientVersion: clientLabel(CONFIG.version), source, routes }
}

function backup(file) {
    const relative = path.relative(PROJECT_ROOT, file).replace(/\\/g, '/'),
        stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..*/, ''),
        target = path.join(PROJECT_ROOT, '_数据', '编辑备份', relative + '_' + stamp)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(file, target)
    return target
}
function safeWriteJson(file, value) {
    const text = JSON.stringify(value, null, 4) + '\n'
    JSON.parse(text)
    const tmp = file + '.tmp_' + process.pid
    const previous = fs.existsSync(file) ? backup(file) : ''
    try {
        fs.writeFileSync(tmp, text)
        fs.renameSync(tmp, file)
    } finally {
        if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true })
    }
    return previous
}

function diffRoutes(before, after) {
    const old = new Map((before?.routes ?? []).map((route) => [route.dungeon_id, route])),
        now = new Map(after.routes.map((route) => [route.dungeon_id, route])),
        added = [...now.keys()].filter((id) => !old.has(id)).sort((a, b) => a - b),
        removed = [...old.keys()].filter((id) => !now.has(id)).sort((a, b) => a - b),
        changed = [...now.keys()].filter((id) => old.has(id) && !same(old.get(id), now.get(id))).sort((a, b) => a - b)
    return { added, removed, changed }
}

function fakeTables(tables, mutate) {
    const cache = new Map(),
        get = (name) => {
            if (!cache.has(name)) cache.set(name, mutate(name, tables.get(name)))
            return cache.get(name)
        }
    return { dir: tables.dir, get, find: (name, id) => get(name).find((row) => row.id === Number(id)) }
}
function expectThrow(label, action) {
    try {
        action()
    } catch {
        console.log(`  [OK] 反向用例：${label}`)
        return true
    }
    console.log(`  [FAIL] 反向用例未拒绝：${label}`)
    return false
}
export function selftest(tables, arena) {
    let ok = true
    const routes = deriveRoutes(tables)
    console.log(`  [OK] 正向：可达 ${routes.dungeons.length} 个副本，生成 ${routes.routes.length} 条路由`)
    ok = routes.routes.length === routes.dungeons.length && ok
    const elements = deriveElements(tables, arena)
    console.log(`  [OK] 正向：abbys_buff 引用 ${Object.keys(elements.elements).length} 个元素`)
    ok =
        expectThrow('副本名册被篡改时不静默选场景', () =>
            deriveRoutes(
                fakeTables(tables, (name, rows) =>
                    name === 'dungeon' ? rows.map((row) => (row.id === 34760 ? { ...row, enemy: '999999#1' } : row)) : rows,
                ),
            ),
        ) && ok
    ok =
        expectThrow('元素目录缺项时拒绝生成', () =>
            deriveElements(tables, {
                ...arena,
                elements: { ...arena.elements, 17001001: undefined },
            }),
        ) && ok
    ok =
        expectThrow('abbys_time 引用不存在的层时拒绝', () =>
            abyssReachableDungeons(
                fakeTables(tables, (name, rows) =>
                    name === 'abbys_time' ? rows.map((row) => ({ ...row, level: row.level + '|99999' })) : rows,
                ),
            ),
        ) && ok
    return ok
}

function main(argv) {
    const args = argv.slice()
    const take = (flag) => {
        const index = args.indexOf(flag)
        if (index < 0) return undefined
        const value = args[index + 1]
        args.splice(index, 2)
        return value
    }
    const tablesDir = take('--tables') ?? CONFIG.tables,
        arenaFile = take('--arena') ?? ARENA_FILE,
        mode = args[0] ?? '--check'
    if (!['--check', '--apply', '--selftest'].includes(mode)) fail(`未知参数 ${mode}`)
    const tables = new Tables(tablesDir),
        arena = readJson(arenaFile)
    if (!arena) fail(`元素目录不存在 ${arenaFile}`)
    if (mode === '--selftest') return selftest(tables, arena) ? 0 : 1
    const previousRoutes = readJson(ROUTES_FILE),
        previousElements = readJson(ELEMENTS_FILE),
        routes = deriveRoutesConfig(tables, previousRoutes),
        elements = deriveElements(tables, arena),
        routeDiff = diffRoutes(previousRoutes, routes),
        oldElements = new Set(Object.keys(previousElements?.elements ?? {}).map(Number)),
        newElements = new Set(Object.keys(elements.elements).map(Number)),
        addedElements = [...newElements].filter((id) => !oldElements.has(id)).sort((a, b) => a - b),
        removedElements = [...oldElements].filter((id) => !newElements.has(id)).sort((a, b) => a - b),
        changedElements = [...newElements].filter(
            (id) => oldElements.has(id) && !same(previousElements.elements[id], elements.elements[id]),
        ).sort((a, b) => a - b)
    console.log(`[路由] ${previousRoutes?.routes?.length ?? 0} → ${routes.routes.length}`)
    console.log(`  新增：${routeDiff.added.join(',') || '无'}`)
    console.log(`  删除：${routeDiff.removed.join(',') || '无'}`)
    console.log(`  变更：${routeDiff.changed.join(',') || '无'}`)
    console.log(`[元素] ${oldElements.size} → ${newElements.size}`)
    console.log(`  新增：${addedElements.join(',') || '无'}`)
    console.log(`  删除：${removedElements.join(',') || '无'}`)
    console.log(`  变更：${changedElements.join(',') || '无'}`)
    const drift =
        !same(previousRoutes, routes) ||
        !same(previousElements, elements)
    if (mode === '--check') {
        console.log(drift ? '[FAIL] 配置与当前表不一致，运行 --apply' : '[OK] 配置与当前表一致')
        return drift ? 1 : 0
    }
    if (!drift) {
        console.log('[OK] 无需写入')
        return 0
    }
    const routeBackup = safeWriteJson(ROUTES_FILE, routes),
        elementBackup = safeWriteJson(ELEMENTS_FILE, elements)
    console.log(`[OK] 已写入 ${ROUTES_FILE}`)
    if (routeBackup) console.log(`  备份 ${routeBackup}`)
    console.log(`[OK] 已写入 ${ELEMENTS_FILE}`)
    if (elementBackup) console.log(`  备份 ${elementBackup}`)
    return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)))
    process.exitCode = main(process.argv.slice(2))
