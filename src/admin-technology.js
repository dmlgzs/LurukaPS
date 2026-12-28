import { AdminMailError } from './admin-mail.js'
import { publishMountSpeed } from './battle.js'
import { syncLinkPower } from './currency.js'
import { ensureHome } from './home.js'
import { affectsMountSpeed } from './mount-speed.js'
import { reconcileRanchTechnology } from './ranch.js'
import { findActor } from './roster-index.js'
import { petView } from './roster-draft.js'
import { manualTechnologies, setTechnology } from './technology.js'
import { reconcileTechnologyPoints, settleTechnologyCost } from './technology-points.js'

const field = (id) => 'tech' + id
function check(ok, message, status) {
    if (!ok) throw new AdminMailError(message, status)
}

// Technologies a player studies with points. Those that follow the player
// level by themselves are left out: the game would unlock them again.
export class AdminTechnology {
    constructor(gm) {
        this.game = gm.game
        this.tables = gm.game.tables
    }
    rows() {
        this.categories ??= this.tables
            .get('home_technology_type')
            .map(({ categroy: id, technologyName: name }) => ({ id, name }))
        return this.categories
    }
    nodes({ id }) {
        return manualTechnologies(this.tables).filter((node) => node.category === id)
    }
    known(state) {
        const levels = state.home?.technology?.levels ?? {}
        return new Set(
            manualTechnologies(this.tables)
                .filter(({ id }) => levels[id]?.level > 0)
                .map(({ id }) => id),
        )
    }
    values(state, row) {
        const known = this.known(state)
        return Object.fromEntries(this.nodes(row).map(({ id }) => [field(id), known.has(id)]))
    }
    brief(state, row) {
        const nodes = this.nodes(row),
            known = this.known(state)
        return {
            key: String(row.id),
            configId: row.id,
            name: row.name,
            detail: `已解锁 ${nodes.filter(({ id }) => known.has(id)).length}/${nodes.length}`,
        }
    }
    detail(state, row) {
        const values = this.values(state, row),
            level = state.player.basic_info.lv
        return {
            ...this.brief(state, row),
            values,
            fields: this.nodes(row).map(({ id, name, needLevel, effect }) => ({
                key: field(id),
                label: effect ? `${name}（${effect}）` : name,
                type: 'boolean',
                group: `玩家 ${needLevel} 级`,
                // An already unlocked one can always be taken back.
                ...(needLevel > level && !values[field(id)] ? { reason: `需要玩家达到 ${needLevel} 级` } : {}),
            })),
            canEdit: true,
            deleteReason: Object.values(values).some(Boolean) ? '' : '当前没有已解锁的科技',
            deleteLabel: '全部取消解锁',
            onlineDelete: true,
            note: '解锁时会一起解锁前置科技，取消时会一起取消依赖它的科技。解锁先用剩余的科技点，不够的自动补足；取消会退回科技点。随玩家等级自动解锁的科技不在此列。',
        }
    }
    // `changes` null takes back every technology of the category.
    apply(state, row, changes, context) {
        const all = new Map(manualTechnologies(this.tables).map((node) => [node.id, node])),
            before = this.known(state),
            wanted = new Set(before),
            level = state.player.basic_info.lv
        const chosen = changes
            ? Object.entries(changes).map(([key, on]) => [this.nodes(row).find(({ id }) => field(id) === key), on])
            : this.nodes(row).map((node) => [node, false])
        check(
            chosen.every(([node, on]) => node && typeof on === 'boolean'),
            '科技或解锁状态无效',
        )
        const unlock = (node) => {
            if (wanted.has(node.id)) return
            wanted.add(node.id)
            for (const id of node.parents) if (all.has(id)) unlock(all.get(id))
        }
        const lock = (node) => {
            wanted.delete(node.id)
            for (const other of all.values()) if (wanted.has(other.id) && other.parents.includes(node.id)) lock(other)
        }
        for (const [node, on] of chosen) if (on) unlock(node)
        for (const [node, on] of chosen) if (!on) lock(node)
        for (const [node, on] of chosen)
            check(wanted.has(node.id) === on, `「${node.name}」的前置科技被取消，不能同时解锁`)
        const added = [...wanted].filter((id) => !before.has(id)).map((id) => all.get(id)),
            removed = [...before].filter((id) => !wanted.has(id)).map((id) => all.get(id))
        check(added.length || removed.length, changes ? '没有修改科技' : '当前没有已解锁的科技', changes ? 400 : 409)
        for (const { name, needLevel } of added) check(level >= needLevel, `「${name}」需要玩家达到 ${needLevel} 级`)

        const now = context?.now ?? this.game.clock()
        ensureHome(this.tables, state)
        const points = reconcileTechnologyPoints(this.tables, state).available
        for (const node of removed) setTechnology(this.tables, state, node.id, 0, now)
        for (const node of added) setTechnology(this.tables, state, node.id, 1, now)
        const cost = (nodes) => nodes.reduce((total, node) => total + node.point, 0)
        const left = settleTechnologyCost(this.tables, state, cost(added) - cost(removed)).available
        reconcileRanchTechnology(this.tables, state)
        syncLinkPower(this.tables, state)
        if (context && state.world.status === 1 && [...added, ...removed].some(affectsMountSpeed))
            publishMountSpeed(context, findActor(petView(state), state.world.mount))
        const names = (nodes) => nodes.map(({ name }) => name).join('、')
        return [
            ['类别', row.name],
            ...(added.length ? [['解锁', names(added)]] : []),
            ...(removed.length ? [['取消解锁', names(removed)]] : []),
            ['剩余科技点', `${points} → ${left}`],
        ]
    }
}
