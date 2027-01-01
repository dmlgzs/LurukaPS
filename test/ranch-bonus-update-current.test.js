import test from 'node:test'
import assert from 'node:assert/strict'
import { ranchBonusFixture, earnRanchPending } from './ranch-bonus-fixture.js'
import { ranchBonusCatalog, updatedRanchBonus, validateRanchBonus } from '../src/ranch-bonus.js'

const ranch = (f) => f.state().home.ranches[201]

test('a ranch saved under older technology numbers keeps working on the current tables', (t) => {
    const f = ranchBonusFixture('ranch-bonus-update')
    t.after(() => f.store.close())
    earnRanchPending(f)
    const current = structuredClone(ranch(f).bonus),
        { byId } = ranchBonusCatalog(f.tables)
    assert.equal(updatedRanchBonus(f.tables, current), undefined)
    // The same record as the previous tables left it, with twice the threshold.
    f.edit((state) => {
        const { families, pendingBonus } = state.home.ranches[201].bonus
        for (const row of Object.values(families)) {
            const { threshold } = byId.get(row.technologyId)
            Object.assign(row, {
                paramsFingerprint: 'older',
                lastThreshold: threshold * 2,
                creditUnits: threshold * 2 - 1,
            })
        }
        for (const row of pendingBonus) row.paramsFingerprint = 'older'
    })
    assert.throws(() => validateRanchBonus(f.tables, ranch(f)))
    f.elapse(86400)
    f.tick()
    const { families } = ranch(f).bonus
    validateRanchBonus(f.tables, ranch(f))
    for (const row of Object.values(families)) assert.equal(row.active, true)
    // Progress is kept, at most one unit short of the next award.
    const renewed = updatedRanchBonus(f.tables, {
        ...current,
        families: Object.fromEntries(
            Object.entries(current.families).map(([kind, row]) => [
                kind,
                { ...row, paramsFingerprint: 'older', lastThreshold: 9999, creditUnits: kind === '3005' ? 5 : 9000 },
            ]),
        ),
    })
    assert.equal(renewed.families[3005].creditUnits, 5)
    assert.equal(renewed.families[3006].creditUnits, byId.get(renewed.families[3006].technologyId).threshold - 1)
    assert.deepEqual(renewed.pendingBonus, current.pendingBonus)
    // A technology the tables no longer have starts again from nothing.
    const gone = structuredClone(current)
    Object.assign(gone.families[3005], { technologyId: 1 })
    assert.deepEqual(updatedRanchBonus(f.tables, gone).families[3005], {
        technologyId: 0,
        paramsFingerprint: '',
        lastThreshold: 0,
        creditUnits: 0,
        active: false,
    })
})
