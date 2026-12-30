import test from 'node:test'
import assert from 'node:assert/strict'
import { Tables, seedPlayer } from '../src/player.js'
import { configuration } from '../src/config.js'
import { soulSkillsAtGrade } from '../src/skills.js'
import { heroModules } from '../src/battle.js'

const c = configuration(),
    tables = new Tables(c.tables)

test('soul essence sub-skill ids outside skill.id still reach hero modules', () => {
    // 10252 的灵子技能 1901280 只在 skill_entry / skillsub_logic / skillsub_ele_value
    // 声明，不在主技能表 skill.id。服务端按 soulessence_grade.skillId/skillLv 原样下发，
    // 不得因为 skill.id 没有该行而崩溃、除零或丢弃（客户端仍会解析子技能）。
    assert.equal(tables.find('skill', 1901280), undefined)
    assert(tables.get('skill_entry').some((row) => row.skillId === 1901280))
    assert(tables.get('skillsub_logic').some((row) => row.skillId === 1901280))
    assert.deepEqual(
        soulSkillsAtGrade(tables, 10252, 0).map((s) => s.skill_id),
        [1901280],
    )
    const s = seedPlayer(tables, 1, 'soul-subskill', { mode: 'sandbox' }),
        h = s.player.heros_info.heros[0]
    h.wguid = 10252
    const skills = heroModules(tables, s, h).modules[1].sub_modules[0].skills.skills
    assert(skills.some((x) => x.skill_id === 1901280))
})
