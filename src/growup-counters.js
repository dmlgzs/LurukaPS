export function addGrowupCounter(g, field, amount = 1, key) {
    if (!amount) return
    for (const target of ['cond_accum_data', 'cond_round_data']) {
        // The current wire only declares event_step_count in accumulated
        // data. Round conditions use the private run-start baseline.
        if (field === 'event_step_count' && target === 'cond_round_data') continue
        const data = (g[target] ??= {})
        if (key === undefined) data[field] = (data[field] ?? 0) + amount
        else {
            const rows = (data[field] ??= [])
            let row = rows.find((entry) => entry.key === key)
            if (!row) rows.push((row = { key, value: 0 }))
            row.value += amount
        }
    }
}
export function addGrowupSpend(g, way, type, amount) {
    if (!amount) return
    const rows = ((g.cond_round_data ??= {}).spend_money ??= [])
    let row = rows.find((entry) => entry.key1 === way && entry.key2 === type)
    if (!row) rows.push((row = { key1: way, key2: type, value: 0 }))
    row.value += amount
}
