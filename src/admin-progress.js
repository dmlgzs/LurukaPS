import { AdminMailError } from './admin-mail.js'
import { battlePassExpCurve, battlePassModel, prepareBattlePass, publishBattlePassRewards } from './battle-pass.js'
import { battlePassLevelInfo } from './battle-pass-buy-level.js'
import { ensureHome } from './home.js'
import { homeLevelNeeds, setHomeLevel } from './home-experience.js'
import { reputationLevels, reputationSnapshot, setReputation } from './reputation.js'
import { switchWorldDifficulty, worldDifficultyUnlocked } from './world-difficulty.js'
import { selectedWorldDifficulty, worldDifficultyCatalogue } from './world-difficulty-catalogue.js'
import { forceWorldLevel, selectedWorldLevel, taskWorldLevel } from './world-level.js'

function check(ok, message, status) {
    if (!ok) throw new AdminMailError(message, status)
}
const number = (key, label, min, max, group) => ({ key, label, type: 'number', min, max, ...(group ? { group } : {}) })
const option = (id, name) => ({ id, name, enabled: true })

// Levels the player raises over time: the battle pass, the home, reputations and
// how hard the world is.
export class AdminProgress {
    constructor(gm) {
        this.game = gm.game
        this.tables = gm.game.tables
        this.editors = {
            battlePass: {
                name: '战令',
                fields: (state) => this.battlePassFields(state),
                set: (...args) => this.setBattlePass(...args),
                initial: () => ({ level: battlePassModel(this.tables).initial, exp: 0 }),
                note: '调低等级后，更高等级的领奖记录会清掉，重新达到时可以再领；已领到的奖励不收回。本周已获经验和是否购买战令不变。',
            },
            home: {
                name: '家园等级',
                fields: (state) => this.homeFields(state),
                set: (...args) => this.setHome(...args),
                initial: () => ({ level: 1, exp: 0 }),
                note: '不发放升级奖励，跳过的等级以后也不会再发；调低等级不收回已领的奖励，也不拆除建筑、不撤下已派工的奇波。只改等级时，当前等级的经验从 0 开始。',
            },
            reputation: {
                name: '声望',
                fields: (state) => this.reputationFields(state),
                set: (...args) => this.setReputations(...args),
                initial: (state) =>
                    Object.fromEntries(
                        Object.keys(this.reputationFields(state).values).map((key) => [
                            key,
                            key.startsWith('level') ? 1 : 0,
                        ]),
                    ),
                note: '只改等级不改数值时，当前等级的声望值从 0 开始。',
            },
            world: {
                name: '世界难度',
                fields: (state) => this.worldFields(state),
                set: (...args) => this.setWorld(...args),
                initial: () => ({
                    ...Object.fromEntries(
                        [...worldDifficultyCatalogue(this.tables).maps].map(([map, levels]) => [
                            'map' + map,
                            Math.min(...levels.keys()),
                        ]),
                    ),
                    worldLevel: 1,
                }),
                note: '标有「未解锁」的难度会强制生效，不补任务记录；玩家在游戏里调低后，要完成对应任务才能再调回来。面板修改不占用免费次数和冷却。',
            },
        }
    }
    rows() {
        return Object.entries(this.editors).map(([id, { name }]) => ({ id, name }))
    }
    battlePass(state) {
        // Preparing writes the season it opens, so views work on a copy.
        return prepareBattlePass(this.tables, { battlePass: structuredClone(state.battlePass) }, this.game.clock())
    }
    battlePassFields(state) {
        const prepared = this.battlePass(state)
        if (!prepared) return { values: {}, fields: [], detail: '当前没有开放的战令' }
        const { season, ledger } = prepared,
            curve = battlePassExpCurve(this.tables, season)
        return {
            values: { level: ledger.level, exp: ledger.exp },
            fields: [
                number('level', '战令等级', 1, season.maxLevel),
                number('exp', `当前等级经验（每级 ${curve}）`, 0, Math.max(curve - 1, ledger.exp)),
            ],
            detail: `Lv.${ledger.level}/${season.maxLevel}`,
        }
    }
    setBattlePass(state, values, before, context) {
        const { season, ledger } = prepareBattlePass(this.tables, state, context.now)
        const lowered = values.level < before.level
        ledger.level = values.level
        ledger.exp = values.exp
        if (lowered) {
            ledger.free = ledger.free.filter((level) => level <= values.level)
            ledger.paid = ledger.paid.filter((level) => level <= values.level)
            if (ledger.soulChoice?.level > values.level) delete ledger.soulChoice
        }
        context.pushBefore('SCProtoBattlePassLevelExpPaySync', battlePassLevelInfo(season, ledger))
        if (lowered) publishBattlePassRewards(context, ledger)
    }
    homeFields(state) {
        const needs = homeLevelNeeds(this.tables),
            level = state.home?.level ?? 1,
            exp = state.home?.exp ?? 0
        return {
            values: { level, exp },
            fields: [
                number('level', '家园等级', 1, needs.length),
                number('exp', `当前等级经验（升级需 ${needs[level - 1]}）`, 0, Math.max(...needs)),
            ],
            detail: `Lv.${level}/${needs.length}`,
        }
    }
    setHome(state, values, before, context, changes) {
        const needs = homeLevelNeeds(this.tables),
            { level } = values,
            exp = level !== before.level && !Object.hasOwn(changes, 'exp') ? 0 : values.exp,
            need = needs[level - 1],
            limit = level === needs.length ? need : need - 1
        check(exp <= limit, `家园 ${level} 级的经验应为 0 至 ${limit}`)
        ensureHome(this.tables, state)
        setHomeLevel(this.tables, state, level, exp)
        context.pushBefore('CSProtoSyncPlayerData', {
            attr_infos: { attrs: state.player.attr_infos.attrs.filter((row) => row.attr_id === 1003) },
        })
    }
    reputationFields(state) {
        const { infos } = reputationSnapshot(this.tables, state),
            values = {},
            fields = []
        for (const { rep_id: id, level, value } of infos) {
            const needs = reputationLevels(this.tables, id),
                name = this.tables.find('groups', id).name
            values['level' + id] = level
            values['value' + id] = value
            fields.push(
                number('level' + id, '声望等级', 1, needs.length, name),
                number('value' + id, '当前等级的声望值', 0, Math.max(...needs.map((need) => need - 1)), name),
            )
        }
        return { values, fields, detail: infos.map(({ level }) => `Lv.${level}`).join(' · ') }
    }
    setReputations(state, values, before, context, changes) {
        for (const key of Object.keys(values).filter((name) => name.startsWith('level'))) {
            const id = Number(key.slice(5)),
                level = values[key]
            // A new level starts empty unless its value was given as well.
            const value = level !== before[key] && !Object.hasOwn(changes, 'value' + id) ? 0 : values['value' + id]
            if (level === before[key] && value === before['value' + id]) continue
            const need = reputationLevels(this.tables, id)[level - 1]
            check(
                value === 0 || value < need,
                need
                    ? `${this.tables.find('groups', id).name} ${level} 级的声望值应为 0 至 ${need - 1}`
                    : `${this.tables.find('groups', id).name}已是最高等级，声望值应为 0`,
            )
            setReputation(this.tables, state, id, level, value)
        }
    }
    worldFields(state) {
        const values = {},
            fields = [],
            locked = (open) => (open ? '' : ' · 未解锁')
        for (const [map, levels] of worldDifficultyCatalogue(this.tables).maps) {
            values['map' + map] = selectedWorldDifficulty(this.tables, state, map)
            fields.push({
                key: 'map' + map,
                label: `${this.tables.find('world_city', map).city || `地图 ${map}`}难度`,
                type: 'select',
                options: [...levels].map(([level, row]) =>
                    option(
                        level,
                        `${row.name}（${row.desc}）${locked(level === Math.min(...levels.keys()) || worldDifficultyUnlocked(state, row))}`,
                    ),
                ),
            })
        }
        const reached = taskWorldLevel(this.tables, state)
        values.worldLevel = selectedWorldLevel(this.tables, state)
        fields.push({
            key: 'worldLevel',
            label: '世界等级',
            type: 'select',
            options: this.tables
                .get('world_difficulty')
                .map((row) => option(row.id, `${row.id} 级 ${row.name}${locked(row.id <= reached)}`)),
        })
        return { values, fields, detail: `世界等级 ${values.worldLevel}` }
    }
    setWorld(state, values, before, context) {
        for (const [key, value] of Object.entries(values)) {
            if (value === before[key]) continue
            if (key === 'worldLevel') forceWorldLevel(context, value)
            else switchWorldDifficulty(context, { map_id: Number(key.slice(3)), difficulty: value }, { force: true })
        }
    }
    values(state, { id }) {
        return this.editors[id].fields(state).values
    }
    brief(state, { id, name }) {
        return { key: id, configId: id, name, detail: this.editors[id].fields(state).detail }
    }
    detail(state, row) {
        const { fields: read, initial, note } = this.editors[row.id],
            { values, fields, detail } = read(state)
        const start = fields.length ? initial(state) : {}
        return {
            key: row.id,
            configId: row.id,
            name: row.name,
            detail,
            values,
            fields,
            canEdit: true,
            deleteReason: Object.entries(start).some(([key, value]) => values[key] !== value) ? '' : '已经是初始状态',
            deleteLabel: `恢复初始${row.name}`,
            onlineDelete: true,
            note,
        }
    }
    // `changes` null goes back to where a new player starts.
    apply(state, row, changes, context) {
        const { fields: read, initial, set } = this.editors[row.id],
            { values: before, fields } = read(state)
        check(fields.length, '当前没有开放的战令', 409)
        const wanted = changes ?? initial(state)
        for (const [key, value] of Object.entries(wanted)) {
            const field = fields.find((candidate) => candidate.key === key)
            check(field, '包含不支持的属性')
            check(
                field.type === 'select'
                    ? field.options.some(({ id }) => id === value)
                    : Number.isSafeInteger(value) && value >= field.min && value <= field.max,
                field.type === 'select' ? `「${field.label}」无效` : `${field.label}应为 ${field.min} 至 ${field.max}`,
            )
        }
        set(
            state,
            { ...before, ...wanted },
            before,
            context ?? {
                id: state.player.basic_info.id,
                state,
                tables: this.tables,
                now: this.game.clock(),
                push() {},
                pushBefore() {},
            },
            wanted,
        )
        const after = read(state).values,
            text = (field, value) =>
                field.type === 'select' ? field.options.find(({ id }) => id === value).name : value
        const summary = fields
            .filter(({ key }) => after[key] !== before[key])
            .map((field) => [
                field.group ? `${field.group} · ${field.label}` : field.label,
                `${text(field, before[field.key])} → ${text(field, after[field.key])}`,
            ])
        check(summary.length, changes ? '没有修改进度' : '已经是初始状态', changes ? 400 : 409)
        return summary
    }
}
