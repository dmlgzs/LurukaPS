import { AdminError } from './admin-gm.js'
import { maximumLevel } from './handlers/progression.js'
import { GameError, textValue } from './handlers/common.js'
import { upgradeInventory } from './inventory.js'
import { pruneAutoCropShortcuts } from './home.js'
import { heroSkillUpgrade } from './hero-skill-upgrades.js'
import { currentRunes, heroSystemSkillLevels } from './hero-equipment.js'
import { heroGradeRows } from './hero-grade.js'
import { syncBattle } from './battle.js'
import { petGrade } from './pets.js'
import { gmPetAppearanceOptions } from './gm-pet-appearance.js'
import { petEditFields, applyPetEdits, skillLevelRows } from './admin-pets.js'
import { mainHeroConfigId } from './main-hero.js'
import { migratePetPresetWire } from './pet-guid-preset-wire.js'
import { soulLevelLimit } from './soul-level.js'
import { applyOrnamentEdits, ornamentEditFields, ornamentSummary } from './admin-ornaments.js'
import { markAchievementSource } from './dirty-rows.js'
import { liveAssetFieldReason } from './admin-live-edits.js'
import { AdminActivities } from './admin-activities.js'
import { AdminGacha } from './admin-gacha.js'
import { AdminDungeons } from './admin-dungeons.js'
import { AdminProgress } from './admin-progress.js'
import { AdminTechnology } from './admin-technology.js'
import { AdminLimits } from './admin-limits.js'

const check = (ok, message, status = 400) => {
    if (!ok) throw new AdminError(status, message)
}
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const integer = (v, min = 0, max = 0xffffffff) => Number.isSafeInteger(v) && v >= min && v <= max
const text = (value) => Buffer.from(value ?? '', 'base64').toString('utf8')
const titles = {
    items: '背包物品',
    pets: '奇波',
    heroes: '角色',
    souls: '灵子',
    ornaments: '装备',
    activities: '活动',
    limits: '次数',
    gacha: '卡池保底',
    technology: '家园科技',
    progress: '等级进度',
    dungeons: '副本进度',
}
const SHOWN = 30 // Entries a bulk preview names one by one.
const numberField = (key, label, min, max) => ({ key, label, type: 'number', min, max })

// Identity reservations and completed acquisition facts survive deletion, just
// as they do after native release. Unknown live references fail closed.
const history = new Set([
    'petProvenance',
    'petGuidMigration',
    'petStarSoulProgress',
    'hatchReceipts',
    'petCaptureResults',
    'petCatchCards',
    'playableChoiceReceipts',
    'charKiboClaims',
    'petEvolutionHistory',
    'petEvolutionProfiles',
    'petHandbook',
    'gmHistory',
])
function references(state, entity, kind, protocol) {
    const guid = String(entity.guid),
        found = new Set(),
        stack = [[state, '']]
    const ownedBattle = new Set(
        kind === 'heroes' ? state.player.heros_info.battle_infos.filter((row) => row.hero_id === guid) : [],
    )
    while (stack.length && found.size < 5) {
        const [value, path] = stack.pop()
        if (value === entity || ownedBattle.has(value)) continue
        if ((typeof value === 'string' || typeof value === 'number') && String(value) === guid) {
            found.add(path)
            continue
        }
        if (!value || typeof value !== 'object') continue
        for (const [key, child] of Object.entries(value)) {
            if (!path && history.has(key)) continue
            if (kind === 'pets' && key === 'pet_duel_group_info') {
                try {
                    migratePetPresetWire(protocol, child, {})
                    const data = protocol.decode('cs.PetDuelGroupInfo', Buffer.from(child, 'base64'))
                    if (
                        (data.pet_guids ?? []).some(
                            (row) => !row.is_trial && [row.guid, row.id].some((id) => String(id) === guid),
                        )
                    )
                        found.add(path + '.' + key)
                } catch {
                    found.add(path + '.' + key)
                }
            }
            if (key === guid) found.add(path + '.' + key)
            stack.push([child, path ? path + '.' + key : key])
        }
    }
    return [...found]
}

export class AdminAssets {
    constructor(gm) {
        this.gm = gm
        this.tables = gm.game.tables
        this.activities = new AdminActivities(gm)
        // Kinds that list something other than owned items.
        this.editors = {
            activities: this.activities,
            limits: new AdminLimits(gm),
            gacha: new AdminGacha(gm),
            technology: new AdminTechnology(gm),
            progress: new AdminProgress(gm),
            dungeons: new AdminDungeons(gm),
        }
    }
    rows(state, kind) {
        check(Object.hasOwn(titles, kind), '资产类别无效')
        if (this.editors[kind]) return this.editors[kind].rows()
        return kind === 'items'
            ? state.player.sbag_infos.items
            : kind === 'pets'
              ? state.pets
              : kind === 'souls'
                ? state.player.soulessence_infos.soulessences
                : kind === 'ornaments'
                  ? (state.ornaments ?? [])
                  : state.player.heros_info.heros
    }
    key(row, index, state, kind) {
        if (this.editors[kind]) return String(row.id)
        return row.guid === undefined || (kind === 'items' && state.inventoryVersion !== 1)
            ? `legacy:${index}`
            : String(row.guid)
    }
    find(state, kind, key) {
        check(typeof key === 'string' && key.length <= 64, '实例标识无效')
        const rows = this.rows(state, kind),
            index = rows.findIndex((row, i) => this.key(row, i, state, kind) === key)
        check(index >= 0, '实例不存在，请重新读取列表', 404)
        check(
            rows.filter((row, i) => this.key(row, i, state, kind) === key).length === 1,
            '实例编号重复，请先恢复有效备份',
            409,
        )
        return { row: rows[index], index, rows }
    }
    // Growth and combat resolve worn souls and equipment through the hero's own binding.
    wearers(state, kind, row) {
        const guid = String(row.guid)
        return state.player.heros_info.heros.filter((hero) =>
            kind === 'souls'
                ? String(hero.wguid ?? 0) === guid
                : (hero.oguid ?? []).some((worn) => String(worn) === guid),
        )
    }
    wornText(state, kind, row) {
        const names = this.wearers(state, kind, row).map(
            (hero) => this.tables.find('hero', hero.conf_id)?.name ?? `角色 ${hero.conf_id}`,
        )
        return names.length ? [`${names.join('、')} 装备中`] : []
    }
    brief(state, kind, row, index) {
        if (this.editors[kind]) return this.editors[kind].brief(state, row)
        if (kind === 'ornaments')
            return {
                key: this.key(row, index, state, kind),
                configId: row.id,
                name: this.tables.find('accessory', row.id)?.name || `未命名 · ${row.id}`,
                detail: [
                    ...ornamentSummary(this.tables, row),
                    row.lock ? '已锁定' : '未锁定',
                    ...this.wornText(state, kind, row),
                ].join(' · '),
            }
        if (kind === 'souls')
            return {
                key: this.key(row, index, state, kind),
                configId: row.id,
                name: this.tables.find('soulessence', row.id)?.name || `未命名 · ${row.id}`,
                detail: [
                    `Lv.${row.lv}`,
                    `${row.advance || 1} 星`,
                    row.lock ? '已锁定' : '未锁定',
                    ...(row.zombie ? ['临时灵子'] : []),
                    ...this.wornText(state, kind, row),
                ].join(' · '),
            }
        const configId = kind === 'items' ? row.itemid : kind === 'pets' ? row.config_id : row.conf_id
        const config = this.tables.find(kind === 'items' ? 'common_item' : kind === 'pets' ? 'pet' : 'hero', configId)
        const name = kind === 'pets' ? text(row.pet_name) || config?.name : config?.name
        return {
            key: this.key(row, index, state, kind),
            configId,
            name: name || `未命名 · ${configId}`,
            detail:
                kind === 'items'
                    ? `数量 ${row.itemnum} · ${row.deadtime ? '到期 ' + new Date(row.deadtime * 1000).toLocaleString('zh-CN') : '永久'}`
                    : `Lv.${kind === 'pets' ? row.lv : row.hero_lv} · ${kind === 'pets' ? (row.is_lock ? '已锁定' : '未锁定') : row.trail ? '临时角色' : '永久角色'}`,
        }
    }
    list(state, kind, query = '', page = 1) {
        check(typeof query === 'string' && query.length <= 100 && integer(page, 1, 1000000), '检索参数无效')
        const q = query.toLocaleLowerCase()
        const all = this.rows(state, kind)
            .map((row, i) => this.brief(state, kind, row, i))
            .filter((row) => `${row.name} ${row.configId} ${row.key}`.toLocaleLowerCase().includes(q))
        return { items: all.slice((page - 1) * 20, page * 20), total: all.length, page }
    }
    deleteReason(state, kind, row) {
        if (kind === 'items') return ''
        if (kind === 'souls') return '面板暂不支持删除灵子，可在游戏内分解'
        if (kind === 'ornaments') return '面板暂不支持删除装备，可在游戏内熔炼'
        if (kind === 'pets' && row.type === 2) return '临时奇波不能修改或删除'
        if (kind === 'pets' && row.is_lock) return '奇波已锁定，请先解锁'
        if (kind === 'heroes') {
            if (row.trail || row.type === 2) return '临时角色不能修改或删除'
            if (row.conf_id === mainHeroConfigId(this.tables, state.player.basic_info.sex) || row.type === 1)
                return '主角不能删除'
            if (
                (row.oguid ?? []).some((v) => String(v) !== '0') ||
                String(row.wguid ?? 0) !== '0' ||
                (row.rune_ids ?? []).some((v) => String(v) !== '0') ||
                (row.pet_id && row.pet_id !== '0')
            )
                return '请先卸下角色装备、符文和携带奇波'
        }
        if (
            kind === 'pets' &&
            ((row.hero_id && row.hero_id !== '0') ||
                row.roulette_pos ||
                row.work_status ||
                row.work_build ||
                row.station_lock ||
                row.can_not_release)
        )
            return '请先解除奇波的携带、骑乘、生产或保护状态'
        const refs = references(state, row, kind, this.gm.protocol)
        if (!refs.length) return ''
        const names = {
            player: '编队／装备',
            home: '家园',
            world: '世界／骑乘',
            roulettes: '轮盘',
            kiboDuelGroups: '奇波对决',
            activities: '活动',
            combat: '战斗',
            abyssRun: '深渊',
            homeFormationBackup: '家园编队',
            entrust: '委托',
        }
        const labels = [...new Set(refs.map((p) => names[p.split('.')[0]] ?? '其他存档引用'))]
        return `仍有${labels.join('、')}，请先解除关联；未开放强制删除`
    }
    soulDetail(state, row, brief) {
        const { cap } = soulLevelLimit(this.tables, state, row)
        const stars = Number(this.tables.get('game').find((r) => r.title === 'SOULESSENCE_MAX_GRADE')?.value)
        check(integer(stars, 1), '灵子星级配置不可用')
        return {
            ...brief,
            values: { level: row.lv, star: row.advance || 1, locked: !!row.lock },
            fields: [
                numberField('level', '等级', 1, Math.max(cap, row.lv)),
                numberField('star', '星级', 1, stars),
                { key: 'locked', label: '锁定', type: 'boolean' },
            ],
            canEdit: !row.zombie,
            deleteReason: this.deleteReason(state, 'souls', row),
            note: `当前玩家等级下，灵子最高 ${cap} 级。修改等级后，当前等级的经验从 0 开始；不消耗也不返还材料。`,
        }
    }
    // What a preview confirms: an edit fails once this differs.
    snapshot(state, kind, key) {
        const { row } = this.find(state, kind, key)
        return this.editors[kind]?.values(state, row, this.gm.game.clock()) ?? row
    }
    // Editable fields of an item, pet or hero. Unlike the full detail, this never
    // searches the save for references, so it also serves whole rosters.
    editable(state, kind, row) {
        const values = {},
            fields = []
        const add = (field, value) => {
            fields.push(field)
            values[field.key] = value
        }
        if (kind === 'items') add(numberField('quantity', '数量', 1, 0xffffffff), row.itemnum)
        else {
            if (kind === 'pets') {
                add({ key: 'name', label: '名称', type: 'text', maxLength: 40 }, text(row.pet_name))
                add({ key: 'locked', label: '锁定', type: 'boolean' }, !!row.is_lock)
                add(
                    {
                        key: 'special',
                        label: '特殊类型',
                        type: 'select',
                        options: gmPetAppearanceOptions(this.tables, row.config_id),
                    },
                    row.special ?? 0,
                )
            }
            const level = kind === 'pets' ? row.lv : row.hero_lv
            const cap = maximumLevel(
                this.tables.get(kind === 'pets' ? 'pet_level' : 'hero_level'),
                state.player.basic_info.lv,
            )
            const minimum =
                kind === 'pets'
                    ? (row.base_lv ?? 1)
                    : (this.tables.get('talent_rank').find((r) => r.heroId === row.conf_id && r.rank === row.hero_rank)
                          ?.rankLevelLimit ?? 1)
            add(numberField('level', '等级', Math.max(1, minimum), Math.max(cap, level)), level)
            add(numberField('experience', '经验', 0, 0xffffffff), (kind === 'pets' ? row.exp : row.hero_exp) ?? 0)
            const favors = this.tables.get(kind === 'pets' ? 'pet_favorability' : 'hero_favorability_exp')
            const ids = favors.map((r) => (kind === 'pets' ? r.level : r.favorabilityLevel))
            add(
                numberField('favor', '好感等级', Math.min(...ids), Math.max(...ids)),
                kind === 'pets' ? (row.favor_lv ?? 1) : (row.favorability_lv ?? 0),
            )
            add(
                numberField('favorExperience', '好感经验', 0, 0xffffffff),
                kind === 'pets' ? (row.favor_val ?? 0) : (row.favorability_exp ?? 0),
            )
            if (kind === 'heroes') {
                const ranks = this.heroRanks(row).map((r) => r.rank),
                    grades = heroGradeRows(row.conf_id).map((r) => r.grade)
                if (ranks.length) add(numberField('rank', '突破阶数', 1, Math.max(...ranks)), row.hero_rank)
                if (grades.length) add(numberField('grade', '定弦', 0, Math.max(...grades)), row.hero_grade ?? 0)
                const skills = String(this.tables.find('hero', row.conf_id)?.skillSystem ?? '')
                    .split('|')
                    .filter(Boolean)
                    .map(Number)
                for (const [slot, id] of skills.entries())
                    if (id > 0) {
                        const levels = skillLevelRows(this.tables, id).map((r) => r.level)
                        add(
                            numberField('skill' + slot, `技能${slot + 1}基础等级`, 1, Math.max(1, ...levels)),
                            row.system_skill_levels?.[slot] ?? 1,
                        )
                    }
            }
        }
        if (kind === 'pets') petEditFields(this.tables, row, add, state)
        return { values, fields }
    }
    detail(state, kind, key) {
        const { row, index } = this.find(state, kind, key)
        if (this.editors[kind]) return this.editors[kind].detail(state, row)
        const brief = this.brief(state, kind, row, index)
        if (kind === 'souls') return this.soulDetail(state, row, brief)
        if (kind === 'ornaments') {
            const { values, fields, editable } = ornamentEditFields(this.tables, row)
            return {
                ...brief,
                values,
                fields,
                canEdit: editable && !row.trial && !row.trail,
                deleteReason: this.deleteReason(state, kind, row),
                note: editable ? '不消耗也不返还材料，不计入强化次数。' : '当前版本没有这件装备的配置，不能修改。',
            }
        }
        const { values, fields } = this.editable(state, kind, row)
        const skillLevels = kind === 'heroes' ? heroSystemSkillLevels(this.tables, row) : null
        const canEdit = !((kind === 'heroes' && (row.trail || row.type === 2)) || (kind === 'pets' && row.type === 2))
        return {
            ...brief,
            values,
            fields,
            ...(skillLevels
                ? {
                      skillLevels: String(this.tables.find('hero', row.conf_id)?.skillSystem ?? '')
                          .split('|')
                          .filter(Boolean)
                          .map(Number)
                          .flatMap((skillId, slot) =>
                              skillId > 0
                                  ? [
                                        {
                                            slot,
                                            skillId,
                                            name: this.tables.find('skill', skillId)?.name ?? `技能${slot + 1}`,
                                            baseLevel: row.system_skill_levels?.[slot] ?? 1,
                                            runeBonus: skillLevels[slot] - (row.system_skill_levels?.[slot] ?? 1),
                                            effectiveLevel: skillLevels[slot],
                                        },
                                    ]
                                  : [],
                          ),
                  }
                : {}),
            canEdit,
            deleteReason: this.deleteReason(state, kind, row),
            note:
                kind === 'items'
                    ? '数量修正不重放获得或消耗记录；到期时间保持不变。'
                    : kind === 'heroes'
                      ? '技能设置修改基础等级；最终等级为基础等级加星赐加成。修改突破阶数后，新阶的星赐需要重新赋予。修改突破和定弦不消耗材料，也不发放升阶奖励；在线修改定弦后，战斗效果在切换地图或重新登录后完整生效。'
                      : kind === 'pets' && state.home?.productionWork?.pets?.[row.guid]
                        ? '该奇波关联生产记录，暂不开放饱食度和劳动等级编辑。'
                        : '仅修改列出的属性，实例身份和装备关系保持不变。',
        }
    }
    heroRanks(row) {
        return this.tables.get('talent_rank').filter((r) => r.heroId === row.conf_id)
    }
    // As after a breakthrough in game, the new stage starts without star gifts.
    heroStage(row, changes) {
        if (Object.hasOwn(changes, 'rank') && changes.rank !== row.hero_rank) {
            check(
                this.heroRanks(row).some((r) => r.rank === changes.rank),
                '突破阶数不存在',
            )
            row.hero_rank = changes.rank
            row.rune_ids = currentRunes(this.tables, row).map(() => 0)
        }
        if (Object.hasOwn(changes, 'grade')) {
            check(
                heroGradeRows(row.conf_id).some((r) => r.grade === changes.grade),
                '定弦等级不存在',
            )
            row.hero_grade = changes.grade
        }
    }
    level(state, kind, row, changes) {
        const pet = kind === 'pets',
            rows = this.tables.get(pet ? 'pet_level' : 'hero_level')
        const lvKey = pet ? 'lv' : 'hero_lv',
            expKey = pet ? 'exp' : 'hero_exp'
        if (Object.hasOwn(changes, 'level')) {
            check(
                integer(changes.level, 1, maximumLevel(rows, state.player.basic_info.lv)),
                '等级超过当前玩家等级允许的上限',
            )
            check(
                rows.some((r) => r.lv === changes.level),
                '等级配置不存在',
            )
            if (pet) check(changes.level >= (row.base_lv ?? 1), '等级不能低于该奇波记录的基础等级')
            row[lvKey] = changes.level
            if (!Object.hasOwn(changes, 'experience')) row[expKey] = 0
        }
        if (!pet && ['level', 'rank'].some((key) => Object.hasOwn(changes, key))) {
            const need = this.heroRanks(row).find((r) => r.rank === row.hero_rank)?.rankLevelLimit
            check(integer(need), '突破阶数配置不可用')
            check(row.hero_lv >= need, `突破 ${row.hero_rank} 阶需要角色达到 ${need} 级`)
        }
        if (Object.hasOwn(changes, 'experience')) row[expKey] = changes.experience
        if (Object.hasOwn(changes, 'level') || Object.hasOwn(changes, 'experience')) {
            const curve = rows.find((r) => r.lv === row[lvKey])
            check(
                curve && integer(row[expKey]) && (curve.exp > 0 ? row[expKey] < curve.exp : row[expKey] === 0),
                '经验必须低于该等级的升级需求；无升级需求时经验为0',
            )
        }
    }
    favor(kind, row, changes) {
        if (!Object.hasOwn(changes, 'favor') && !Object.hasOwn(changes, 'favorExperience')) return
        const pet = kind === 'pets',
            levels = this.tables.get(pet ? 'pet_favorability' : 'hero_favorability_exp')
        const lvKey = pet ? 'favor_lv' : 'favorability_lv',
            expKey = pet ? 'favor_val' : 'favorability_exp'
        if (Object.hasOwn(changes, 'favor')) {
            check(
                integer(changes.favor) && levels.some((r) => (pet ? r.level : r.favorabilityLevel) === changes.favor),
                '好感等级不存在',
            )
            row[lvKey] = changes.favor
            if (!Object.hasOwn(changes, 'favorExperience')) row[expKey] = 0
        }
        if (Object.hasOwn(changes, 'favorExperience')) row[expKey] = changes.favorExperience
        const curve = levels.find((r) => (pet ? r.level : r.favorabilityLevel) === (row[lvKey] ?? (pet ? 1 : 0)))
        const need = pet ? curve?.exp : curve?.favorabilityExp
        check(
            integer(row[expKey]) && (need > 0 ? row[expKey] < need : need === 0 && row[expKey] === 0),
            '好感经验超出当前等级范围',
        )
    }
    soul(state, row, changes) {
        if (Object.hasOwn(changes, 'level')) {
            const { cap } = soulLevelLimit(this.tables, state, row)
            check(integer(changes.level, 1, cap), `灵子等级应为 1 至 ${cap}，上限随玩家等级提高`)
            const { rarity } = this.tables.find('soulessence', row.id)
            check(
                this.tables.get('soulessence_level').some((r) => r.rarity === rarity && r.lv === changes.level),
                '灵子等级配置不存在',
            )
            row.lv = changes.level
            row.exp = 0
        }
        if (Object.hasOwn(changes, 'star')) {
            // The saved star is one-based; its skill tier is zero-based.
            check(
                integer(changes.star, 1) &&
                    this.tables
                        .get('soulessence_grade')
                        .some((r) => r.soulessenceId === row.id && r.grade === changes.star - 1),
                '灵子星级不存在',
            )
            row.advance = changes.star
        }
        if (Object.hasOwn(changes, 'locked')) {
            check(typeof changes.locked === 'boolean', '锁定状态无效')
            row.lock = changes.locked
        }
    }
    changed(before, after) {
        const display = (field, value) =>
            field.type === 'boolean'
                ? value
                    ? '是'
                    : '否'
                : field.type === 'select'
                  ? (field.options.find((r) => r.id === value)?.name ?? value)
                  : value
        return before.fields
            .filter((field) => before.values[field.key] !== after.values[field.key])
            .map((field) => [
                field.label,
                `${display(field, before.values[field.key])} → ${display(field, after.values[field.key])}`,
            ])
    }
    activity(state, row, before, { key, action, changes }, context) {
        const reset = action === 'delete'
        const empty = changes === undefined || (object(changes) && Object.keys(changes).length === 0)
        if (reset) {
            check(empty, '重置操作不能附带属性修改')
            check(this.activities.started(state, row), '该活动没有可重置的进度', 409)
            this.activities.reset(state, row)
        } else {
            check(
                object(changes) &&
                    !empty &&
                    Object.keys(changes).every((name) => before.fields.some((field) => field.key === name)),
                '没有修改或包含不支持的属性',
            )
            this.activities.update(state, row, changes)
        }
        if (context) this.activities.publish(context, row)
        return {
            summary: [
                ['活动', `${before.name} · ID ${key}`],
                ...(reset
                    ? [['影响', '清空该玩家在此活动中的进度和领奖记录，奖励可以重新领取；已发出的奖励不收回']]
                    : this.changed(before, this.detail(state, 'activities', key))),
            ],
            label: reset ? '重置活动进度' : '修改活动进度',
        }
    }
    counters(state, row, { kind, action, changes }, context) {
        const reset = action === 'delete'
        check(reset ? changes === undefined : object(changes), `${titles[kind]}修改无效`)
        return {
            summary: this.editors[kind].apply(state, row, reset ? null : changes, context),
            label: `${reset ? { limits: '恢复', gacha: '清零', technology: '取消', progress: '重置', dungeons: '清除' }[kind] : '修改'}${titles[kind]}`,
        }
    }
    syncActors(state, kind, context, ranked) {
        if (kind === 'pets') state.petRevision = (state.petRevision ?? 0) + 1
        if (!context || kind === 'heroes')
            syncBattle(
                context ?? {
                    id: state.player.basic_info.id,
                    state,
                    tables: this.tables,
                    now: this.gm.game.clock(),
                    push() {},
                    pushBefore() {},
                },
            )
        if (context && kind === 'heroes') {
            if (ranked) markAchievementSource(state, 'hero-rank')
            context.pushBefore('CSProtoSyncPlayerData', { heros_info: state.player.heros_info })
        }
    }
    // What a full upgrade still raises on one hero or pet: level, breakthrough,
    // star gifts, skills and aptitudes. Looks, genes and talents are choices and
    // stay; favor and tuning are raised only when asked for.
    fullChanges(state, kind, row, { favor, grade }, { fields, values } = this.editable(state, kind, row)) {
        const changes = {}
        const raise = (field, target) => {
            if (target > values[field]) changes[field] = target
        }
        const limits = new Map(fields.map((field) => [field.key, field.max]))
        raise('level', limits.get('level'))
        if (favor) raise('favor', limits.get('favor'))
        if (kind === 'pets') {
            for (const [name, max] of limits) if (/^(potential|petSkill)\d+$/.test(name)) raise(name, max)
            return changes
        }
        if (grade && limits.has('grade')) raise('grade', limits.get('grade'))
        const probe = structuredClone(row)
        probe.hero_lv = limits.get('level')
        if (limits.has('rank')) {
            const ranks = this.heroRanks(row).filter((rank) => rank.rankLevelLimit <= probe.hero_lv)
            raise('rank', Math.max(0, ...ranks.map((rank) => rank.rank)))
            probe.hero_rank = changes.rank ?? row.hero_rank
            if (
                currentRunes(this.tables, probe).some(
                    (rune, slot) => probe.rune_ids?.[slot] !== rune.id || changes.rank,
                )
            )
                changes.runes = true
        }
        for (const [name, max] of limits) {
            if (!name.startsWith('skill')) continue
            const slot = Number(name.slice(5))
            let level = values[name]
            try {
                for (; level < max; level++) {
                    probe.system_skill_levels = Object.assign([], row.system_skill_levels, { [slot]: level })
                    heroSkillUpgrade(this.tables, probe, slot)
                }
            } catch (error) {
                // The next level needs more than this player level allows.
                if (!(error instanceof GameError)) throw error
            }
            raise(name, level)
        }
        return changes
    }
    // Resolves what one bulk upgrade covers. Those that cannot be edited now or
    // are complete already are left out and reported.
    planFull(state, operation, online) {
        const { kind, keys, options } = operation
        check(['heroes', 'pets'].includes(kind), '只有角色和奇波可以一键养满')
        check(
            Object.keys(operation).every((key) => ['kind', 'action', 'keys', 'options'].includes(key)) &&
                object(options) &&
                Object.entries(options).every(
                    ([key, on]) => ['favor', 'grade'].includes(key) && typeof on === 'boolean',
                ) &&
                (keys === 'all' ||
                    (Array.isArray(keys) &&
                        keys.length > 0 &&
                        keys.length <= 1000 &&
                        new Set(keys).size === keys.length)),
            '一键养满的选择无效',
        )
        const chosen =
            keys === 'all'
                ? this.rows(state, kind).map((row, index) => this.key(row, index, state, kind))
                : structuredClone(keys)
        const skipped = [],
            ready = []
        for (const key of chosen) {
            const { row, index } = this.find(state, kind, key)
            const reason =
                row.trail || row.type === 2
                    ? '临时实例不能修改'
                    : (online && liveAssetFieldReason(this.gm, state, kind, row, 'level')) ||
                      (Object.keys(this.fullChanges(state, kind, row, options)).length ? '' : '已经养满')
            if (reason) skipped.push([this.brief(state, kind, row, index).name, reason])
            else ready.push(key)
        }
        check(
            ready.length,
            skipped.every(([, reason]) => reason === '已经养满') ? '所选都已经养满' : skipped[0]?.[1],
            409,
        )
        return { operation: { kind, action: 'full', keys: ready, options: { ...options } }, skipped }
    }
    full(state, { kind, keys, options }, context) {
        const summary = []
        let ranked = false
        for (const key of keys) {
            const { row, index } = this.find(state, kind, key),
                before = this.editable(state, kind, row),
                { runes, ...changes } = this.fullChanges(state, kind, row, options, before)
            const reason = context && liveAssetFieldReason(this.gm, state, kind, row, 'level')
            check(!reason, reason, 409)
            check(runes || Object.keys(changes).length, '所选内容已变化，请重新预览', 409)
            this.updateActor(state, kind, row, changes, before.fields)
            if (runes) row.rune_ids = currentRunes(this.tables, row).map((rune) => rune.id)
            ranked ||= Object.hasOwn(changes, 'rank')
            const { name } = this.brief(state, kind, row, index),
                changed = this.changed(before, this.editable(state, kind, row)).filter(
                    ([label]) => !/经验$/.test(label),
                )
            summary.push([
                name,
                [...changed.map(([label, text]) => `${label} ${text}`), ...(runes ? ['星赐全部赋予'] : [])].join('，'),
            ])
        }
        this.syncActors(state, kind, context, ranked)
        return {
            summary: [
                ['数量', `${titles[kind]} ${keys.length} 个`],
                ...summary.slice(0, SHOWN),
                ...(summary.length > SHOWN ? [['其余', `${summary.length - SHOWN} 个从略`]] : []),
            ],
            label: `一键养满${titles[kind]}`,
        }
    }
    updateActor(state, kind, row, changes, fields, rng) {
        if (kind === 'heroes') this.heroStage(row, changes)
        this.level(state, kind, row, changes)
        this.favor(kind, row, changes)
        if (kind === 'pets') {
            if (Object.hasOwn(changes, 'name')) {
                check(typeof changes.name === 'string', '名称无效')
                row.pet_name = textValue(Buffer.from(changes.name).toString('base64'), 20)
            }
            if (Object.hasOwn(changes, 'locked')) {
                check(typeof changes.locked === 'boolean', '锁定状态无效')
                row.is_lock = changes.locked
            }
            if (Object.hasOwn(changes, 'special')) check(integer(changes.special, 0, 5), '特殊类型无效')
            const genesChanged = applyPetEdits(this.tables, state, row, changes, fields, rng)
            if (
                Object.hasOwn(changes, 'level') ||
                genesChanged ||
                Object.keys(changes).some((key) => /^potential\d+$/.test(key))
            )
                row.grade = petGrade(this.tables, row)
        } else {
            const count = String(this.tables.find('hero', row.conf_id)?.skillSystem ?? '')
                .split('|')
                .filter(Boolean).length
            if (Object.keys(changes).some((key) => key.startsWith('skill')))
                row.system_skill_levels = Array.from(
                    { length: Math.max(count, row.system_skill_levels?.length ?? 0) },
                    (_, i) => row.system_skill_levels?.[i] ?? 1,
                )
            for (const field of fields.filter((f) => f.key.startsWith('skill')))
                if ([field.key, 'level', 'rank'].some((key) => Object.hasOwn(changes, key))) {
                    const target = changes[field.key] ?? row.system_skill_levels?.[Number(field.key.slice(5))] ?? 1,
                        slot = Number(field.key.slice(5))
                    check(integer(target, 1, field.max), '技能等级无效')
                    const probe = structuredClone(row)
                    probe.system_skill_levels = Array.from(
                        { length: Math.max(count, row.system_skill_levels?.length ?? 0) },
                        (_, i) => row.system_skill_levels?.[i] ?? 1,
                    )
                    for (let level = 1; level < target; level++) {
                        probe.system_skill_levels[slot] = level
                        heroSkillUpgrade(this.tables, probe, slot)
                    }
                    if (Object.hasOwn(changes, field.key)) row.system_skill_levels[slot] = target
                }
        }
    }
    apply(state, operation, context = null, rng) {
        if (operation?.action === 'full') return this.full(state, operation, context)
        check(object(operation) && ['update', 'delete'].includes(operation.action), '资产操作无效')
        check(
            Object.keys(operation).every((key) => ['kind', 'key', 'action', 'changes'].includes(key)),
            '包含不支持的操作字段',
        )
        const { kind, key, action, changes } = operation
        const { row, index, rows } = this.find(state, kind, key),
            before = this.detail(state, kind, key)
        if (kind === 'activities') return this.activity(state, row, before, operation, context)
        if (this.editors[kind]) return this.counters(state, row, operation, context)
        if (kind === 'items')
            check((row.itemtype ?? 3) === 3 && this.tables.find('common_item', row.itemid), '仅支持普通背包物品')
        if (kind === 'items' && state.inventoryVersion !== 1) upgradeInventory(state)
        check(before.canEdit, '临时实例不能修改或删除', 409)
        let summary
        if (action === 'delete') {
            check(!before.deleteReason, before.deleteReason, 409)
            check(
                changes === undefined || (object(changes) && Object.keys(changes).length === 0),
                '删除操作不能附带属性修改',
            )
            rows.splice(index, 1)
            if (kind === 'heroes')
                state.player.heros_info.battle_infos = state.player.heros_info.battle_infos.filter(
                    (r) => r.hero_id !== key,
                )
            summary = [
                ['资产', `${titles[kind]} · ${before.name}`],
                ['实例', key],
                ['影响', '仅删除该实例，不发放返还奖励；历史获得记录保留'],
            ]
        } else {
            check(
                object(changes) &&
                    Object.keys(changes).length > 0 &&
                    Object.keys(changes).every((key) => before.fields.some((f) => f.key === key)),
                '没有修改或包含不支持的属性',
            )
            if (kind === 'items') {
                check((row.itemtype ?? 3) === 3 && this.tables.find('common_item', row.itemid), '仅支持普通背包物品')
                check(integer(changes.quantity, 1), '物品数量必须为1至4294967295的整数')
                row.itemnum = changes.quantity
            } else if (kind === 'souls') this.soul(state, row, changes)
            else if (kind === 'ornaments') applyOrnamentEdits(this.tables, row, changes, check)
            else this.updateActor(state, kind, row, changes, before.fields, rng)
            const after = this.detail(state, kind, this.key(row, rows.indexOf(row), state, kind))
            summary = [['资产', `${titles[kind]} · ${before.name}`], ['实例', key], ...this.changed(before, after)]
            if (kind === 'pets' && (Object.hasOwn(changes, 'special') || Object.hasOwn(changes, 'colorful')))
                summary.push(['保存配色', `模型 ${row.color ?? 0} · 星彩 ${row.colorful ?? 0}`])
        }
        if (kind === 'items') pruneAutoCropShortcuts(state)
        else {
            this.syncActors(state, kind, context, Object.hasOwn(changes ?? {}, 'rank'))
            if (kind === 'ornaments') {
                state.ornamentRevision = (state.ornamentRevision ?? 0) + 1
                if (context) {
                    const smeltNum = state.ornamentSmeltNum || 0
                    markAchievementSource(state, 'ornaments')
                    context.pushBefore('CSProtoUpdateOrnament', { ornaments: [row], guid: [], smelt_num: smeltNum })
                    context.ornamentSync = { revision: state.ornamentRevision, smeltNum }
                }
            }
            // Same route as levelling in game: the changed instance is sent on
            // its own, and only its wearers' attributes are recalculated.
            if (
                context &&
                ['souls', 'ornaments'].includes(kind) &&
                ['level', 'star', 'quality'].some((key) => Object.hasOwn(changes, key))
            ) {
                const owners = new Set(this.wearers(state, kind, row).map((hero) => hero.guid))
                if (owners.size) context.heroGrowth = { owners, attributesChanged: true, skipHeroProfile: true }
            }
        }
        return { summary, label: `${action === 'delete' ? '删除' : '修改'}${titles[kind]}` }
    }
}
