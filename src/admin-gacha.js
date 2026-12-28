import { AdminMailError } from './admin-mail.js'

const plain = (text) => String(text ?? '').replace(/<[^>]*>/g, '')
function check(ok, message, status) {
    if (!ok) throw new AdminMailError(message, status)
}

// Draws one player has made towards each pool's guarantees.
export class AdminGacha {
    constructor(gm) {
        this.game = gm.game
    }
    get engine() {
        return this.game.gacha.engine()
    }
    rows() {
        return [...this.engine.catalog.pools.values()].map((config) => ({ id: config.gachaId, config }))
    }
    // The counters as a login would show them, with shared ones filled in.
    pools(state) {
        const draft = { gacha: { ...state.gacha, pools: structuredClone(state.gacha?.pools ?? {}) } }
        return new Map(this.engine.view(draft).map((pool) => [pool.gacha_pool.pool_id, pool]))
    }
    // Guarantees that can still be reached by counting draws.
    guarantees({ config }, { pity }) {
        return this.engine.catalog.rules(config).flatMap((rule) => {
            const saved = pity.find((row) => row.pity_id === rule.guaranteeId)
            if (rule.guaranteeCount < 2 || (!rule.isRepeatable && saved.is_completed)) return []
            return { rule, key: 'pity' + rule.guaranteeId, count: saved.pity_count, target: this.target(rule) }
        })
    }
    target({ desc, gacha_pool_type_list: buckets }) {
        const [, named] = plain(desc).split('必定获得')
        if (named) return named
        return String(buckets).startsWith('UP_soul') ? '当期五星灵子' : '当期五星角色'
    }
    // Other pools of the type that count the same guarantee.
    shared({ config }, rule) {
        if (!rule.isInheritable) return []
        const { catalog } = this.engine
        return [...catalog.pools.values()].filter(
            (other) =>
                other.gachaId !== config.gachaId &&
                other.gachaType === config.gachaType &&
                catalog
                    .rules(other)
                    .some(
                        (row) =>
                            row.isInheritable &&
                            row.guaranteepoolId === rule.guaranteepoolId &&
                            row.guaranteeType === rule.guaranteeType,
                    ),
        )
    }
    values(state, row) {
        const pool = this.pools(state).get(row.id)
        return Object.fromEntries(this.guarantees(row, pool).map(({ key, count }) => [key, count]))
    }
    brief(state, row, pool = this.pools(state).get(row.id)) {
        return {
            key: String(row.id),
            configId: row.id,
            name: row.config.gachaName || `未命名 · ${row.id}`,
            detail: [
                ...this.guarantees(row, pool).map(
                    ({ rule, count, target }) =>
                        `${target.includes('五星') ? '五星' : '四星'} ${count}/${rule.guaranteeCount}`,
                ),
                `累计 ${pool.gacha_pool.pool_draw_count} 抽`,
            ].join(' · '),
        }
    }
    detail(state, row) {
        const pool = this.pools(state).get(row.id),
            guarantees = this.guarantees(row, pool),
            names = new Set(guarantees.flatMap(({ rule }) => this.shared(row, rule).map((other) => other.gachaName)))
        return {
            ...this.brief(state, row, pool),
            values: Object.fromEntries(guarantees.map(({ key, count }) => [key, count])),
            fields: guarantees.map(({ rule, key, count, target }) => ({
                key,
                label: `${target}：已垫抽数（${rule.guaranteeCount} 抽必得）`,
                type: 'number',
                min: 0,
                max: Math.max(rule.guaranteeCount - 1, count),
            })),
            canEdit: true,
            deleteReason: guarantees.some(({ count }) => count) ? '' : '当前没有已垫的抽数',
            deleteLabel: '清零已垫抽数',
            onlineDelete: true,
            note: [
                '填到最大值时，下一抽必得。只改保底计数，抽卡概率、累计抽数、抽卡记录和累抽奖励都不变。',
                names.size ? `与${[...names].map((name) => `「${name}」`).join('')}共用保底，会一起修改。` : '',
            ].join(''),
        }
    }
    // `changes` null clears every counter of the pool.
    apply(state, row, changes, context) {
        const { engine } = this
        engine.view(state)
        const entry = engine.catalog.state(state, row.config),
            before = this.guarantees(row, entry),
            summary = []
        check(
            Object.keys(changes ?? {}).every((name) => before.some(({ key }) => key === name)),
            '保底已变化，请重新读取',
            409,
        )
        for (const { rule, key, count, target } of before) {
            const next = changes ? (changes[key] ?? count) : 0
            if (next === count) continue
            check(
                Number.isSafeInteger(next) && next >= 0 && next < rule.guaranteeCount,
                `「${target}」的已垫抽数应为 0 至 ${rule.guaranteeCount - 1}`,
            )
            entry.pity.find((saved) => saved.pity_id === rule.guaranteeId).pity_count = next
            summary.push([target, `已垫 ${count} → ${next}`])
        }
        check(summary.length, changes ? '没有修改保底' : '当前没有已垫的抽数', changes ? 400 : 409)
        // Otherwise the first draw would take the counts of an earlier pool.
        entry.inheritance_initialized = true
        const others = engine.propagate(state, row.config, entry, engine.catalog.rules(row.config))
        if (others.length)
            summary.push([
                '同时修改',
                others.map(({ gacha_pool: { pool_id } }) => engine.catalog.pools.get(pool_id).gachaName).join('、'),
            ])
        context?.pushBefore('CSProtoGachaData', this.game.gacha.snapshot(state))
        return [['卡池', `${this.brief(state, row).name} · ID ${row.id}`], ...summary]
    }
}
