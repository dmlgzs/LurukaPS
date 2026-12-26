// 11914 quotes the chance in basis points. 10714 reports the draw as a
// percentage. Forced outcomes do not use RNG and retain their old sentinels.
export function catchRollPercent(probability, roll) {
    if (probability === 10000) return 1
    if (probability === 0) return 0
    return roll / 100
}
