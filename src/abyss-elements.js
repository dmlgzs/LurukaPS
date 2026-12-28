import catalog from '../configs/abyss-elements.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { observeArtifactSource } from './source-diagnostics.js'

observeArtifactSource('abyss-elements', catalog)
export function requireAbyssElement(id) {
    const row = catalog.elements?.[id]
    ensure(
        catalog.schema === 1 &&
            Number.isSafeInteger(id) &&
            id > 0 &&
            row?.id === id &&
            row.asset === `Assets/ResourcesAssets/Config/Battle/Element/Assets/ast_${id}.asset` &&
            row.local_id === '0' &&
            typeof row.snapshot === 'boolean' &&
            typeof row.isLasting === 'boolean' &&
            typeof row.type === 'string' &&
            row.type.startsWith('Azur.Core.MMap.Config'),
        'Abyss buff element resource is unavailable',
        ErrorCode.GameConfig,
    )
    return row
}
