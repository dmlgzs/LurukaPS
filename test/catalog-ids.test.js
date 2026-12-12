import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogIds } from '../src/catalog-ids.js'

test('identity lookup reuses a loaded directory and validates replacements and changed lengths', () => {
    let reads = 0
    const rows = [
        {
            get id() {
                reads++
                return 1
            },
        },
        { id: 2 },
    ]
    assert(catalogIds(rows).has(1))
    assert(catalogIds(rows).has(2))
    assert.equal(reads, 1)
    assert.equal(catalogIds([{ id: 1 }, { id: 1 }]), undefined)
    assert.equal(catalogIds([{ id: 3 }]).has(1), false)
    rows.push({ id: 2 })
    assert.equal(catalogIds(rows), undefined)
    const wide = [{ id: 2 ** 32 }]
    assert(catalogIds(wide).has(2 ** 32))
    assert.equal(catalogIds(wide, 0xffffffff), undefined)
})
