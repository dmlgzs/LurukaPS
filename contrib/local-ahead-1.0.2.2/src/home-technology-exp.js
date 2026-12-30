import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const MAX = 0xffffffff
const uint = (value, name) => {
    ensure(Number.isSafeInteger(value) && value >= 0 && value <= MAX, `Invalid ${name}`, ErrorCode.GameConfig)
    return value
}

// products.technologyExp / home_drop.technologyExp are "type#exp" lists
// (Home.proto techExpInfo{type,exp}). The client has no exp→point conversion:
// TechnologyStore.TechnologyPoint returns the server-sent common point value
// and HomeBuildData never keeps techExp. The server therefore carries the
// client-defined values verbatim instead of inventing a conversion.
export function parseTechnologyExp(value, context = 'technology exp') {
    if (value === undefined || value === null || value === '') return []
    ensure(typeof value === 'string', `Invalid ${context}`, ErrorCode.GameConfig)
    const out = [],
        seen = new Set()
    for (const segment of value.split('|')) {
        if (!segment) continue
        const parts = segment.split('#')
        ensure(parts.length === 2, `Invalid ${context} segment`, ErrorCode.GameConfig)
        const type = Number(parts[0]),
            exp = Number(parts[1])
        ensure(Number.isSafeInteger(type) && type > 0 && type <= MAX, `Invalid ${context} type`, ErrorCode.GameConfig)
        ensure(Number.isSafeInteger(exp) && exp > 0 && exp <= MAX, `Invalid ${context} amount`, ErrorCode.GameConfig)
        ensure(!seen.has(type), `Duplicate ${context} type`, ErrorCode.GameConfig)
        seen.add(type)
        out.push({ type, exp })
    }
    return out
}

export function addBuildTechnologyExp(build, gains) {
    ensure(build && typeof build === 'object', 'Invalid home build', ErrorCode.GameConfig)
    if (!gains.length) return false
    const merged = new Map()
    for (const row of build.tech_exp ?? []) {
        ensure(
            row &&
                Number.isSafeInteger(row.type) &&
                row.type > 0 &&
                row.type <= MAX &&
                Number.isSafeInteger(row.exp) &&
                row.exp > 0 &&
                row.exp <= MAX &&
                !merged.has(row.type),
            'Invalid saved home technology exp',
            ErrorCode.GameConfig,
        )
        merged.set(row.type, row.exp)
    }
    for (const { type, exp } of gains) {
        const total = uint((merged.get(type) ?? 0) + uint(exp, 'technology exp gain'), 'technology exp total')
        merged.set(type, total)
    }
    build.tech_exp = [...merged]
        .sort((a, b) => a[0] - b[0])
        .map(([type, exp]) => ({ type, exp }))
    return true
}

// Called once per claimed production output. A recipe's technologyExp is per
// crafted product, so the claimed product count multiplies it. The recipe table
// depends on the job family: products for ordinary/cooking, accessory_product
// for accessory production. Unknown exp types are kept as-is: techExpInfo.type
// is an open uint32 and product 710021 legitimately uses type 4, which has no
// home_technology_type row.
export function grantProductionTechnologyExp(tables, build, productCounts, table = 'products') {
    const gains = []
    for (const [productId, count] of productCounts) {
        const product = tables.find(table, productId)
        ensure(product, 'Unknown production recipe', ErrorCode.GameConfig)
        ensure(Number.isSafeInteger(count) && count > 0 && count <= MAX, 'Invalid production output count', ErrorCode.GameConfig)
        for (const { type, exp } of parseTechnologyExp(
            product.technologyExp,
            `${table}.${productId}.technologyExp`,
        )) {
            gains.push({ type, exp: uint(exp * count, 'technology exp gain') })
        }
    }
    return addBuildTechnologyExp(build, gains)
}
