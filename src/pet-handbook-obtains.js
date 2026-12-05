import { PetAcquisitionSource } from './pet-acquisition-context.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    sources = new Set(Object.values(PetAcquisitionSource)),
    warned = new Set()
function diagnose(reason, petId) {
    const key = reason + ':' + petId
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    try {
        console.warn(
            '[pet-handbook-obtains] ' +
                JSON.stringify({ reason, petId, action: 'preserve-optional-data-continue-grant' }),
        )
    } catch {
        // Presentation history must not reject an otherwise valid pet reward.
    }
}
export function handbookObtainCount(row) {
    const lower = uint(row.report_reward_times) ? row.report_reward_times : 0
    if (row.obtain_count === undefined) return lower
    if (!uint(row.obtain_count)) {
        diagnose('invalid-obtain-history', row.pet_id)
        return lower
    }
    return Math.max(lower, row.obtain_count)
}
export function handbookObtainSource(row) {
    if (row.source === undefined) return PetAcquisitionSource.None
    if (sources.has(row.source)) return row.source
    diagnose('unknown-obtain-source', row.pet_id)
    return PetAcquisitionSource.None
}
export function recordHandbookObtain(row, source) {
    const valid = row.obtain_count === undefined || uint(row.obtain_count),
        count = handbookObtainCount(row)
    if (!sources.has(source) || source === PetAcquisitionSource.None)
        diagnose('unclassified-acquisition-source', row.pet_id)
    return {
        ...row,
        ...(valid ? { obtain_count: Math.min(0xffffffff, count + 1) } : {}),
        source: sources.has(source) ? source : PetAcquisitionSource.None,
    }
}
