import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { permanentHeroCount } from '../src/hero-count-progress.js'
import { noviceTaskValue } from '../src/novice-tasks.js'
import { tableExportManifest } from '../src/table-source.js'

const forms = { 199011: 199002, 199012: 199001 }
// The 1.0 export has neither the form table nor system 45. Clone the base
// avatars so this covers the roster contract, not 1.1 combat numbers.
function prepareTables(tables) {
    const extend = (name, rows) => {
        const current = tables.get(name)
        const added = rows(current).filter((row) => !current.some((old) => old.id === row.id))
        tables.cache.set(name, [...current, ...added])
    }
    extend('hero', (rows) =>
        Object.entries(forms).map(([id, base]) => ({ ...rows.find((row) => row.id === base), id: Number(id) })),
    )
    for (const name of ['hero_rank', 'hero_grade', 'talent_rank'])
        extend(name, (rows) =>
            Object.entries(forms).flatMap(([id, base]) =>
                rows
                    .filter((row) => row.heroId === base)
                    .map((row) => ({ ...row, id: Number(id) * 100 + row.id, heroId: Number(id) })),
            ),
        )
    // The real unlock needs main-story progress; a level stands in for it here.
    const systems = tables.get('system_unlock'),
        form = systems.find((row) => row.id === 45) ?? systems.find((row) => row.id === 34)
    tables.cache.set('system_unlock', [
        ...systems.filter((row) => row.id !== 45),
        { ...form, id: 45, unlockCondi: '2004#30' },
    ])
    tableExportManifest(tables).names.add('hero_transformation')
    tables.cache.set('hero_transformation', [
        { id: 101, HeroID: '199001|199002' },
        { id: 102, HeroID: '199012|199011' },
    ])
}
const text = (value) => Buffer.from(String(value)).toString('base64')

test('6056 swaps the owned protagonist form in every team and survives login', (t) => {
    const f = achievementFixture('main-form', ':memory:', { prepareTables })
    t.after(() => f.store.close())
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const row = (id) => f.state().player.heros_info.heros.find((h) => h.conf_id === id)
    const give = (type, id) => f.call('GMCommand', { command: text('give'), args: [type, id, 1].map(text) })
    const base = row(199001).guid
    assert.equal(
        f.entryPackets.some((p) => p.id === 6057),
        false,
        'one form needs no list',
    )

    give(5, 500023)
    const pet = f.state().pets.find((p) => p.config_id === 500023).guid
    for (const id of [1, 2])
        f.call('QuickChangeGroupInfo', { type: 1, id, infos: [{ hero_guid: base, pet_guid: pet }] })
    const count = permanentHeroCount(f.tables, f.state())
    const granted = give(1, 199012)
    const wind = row(199012).guid
    const listed = granted.findIndex((p) => p.id === 6057)
    assert(granted.findIndex((p) => p.id === 5008 && decode(p).heros_info?.heros.some((h) => h.guid === wind)) < listed)
    assert.deepEqual(decode(granted[listed]), { form_guids: [base, wind], active_guid: base })
    assert.equal(permanentHeroCount(f.tables, f.state()), count, 'forms are one character')

    f.store.transact(f.session.id, 0, (s) => void (s.player.basic_info.lv = 30))
    const packets = f.call('SwitchMainHeroForm', { u64: wind })
    const sync = packets.findIndex((p) => p.id === 6057)
    assert.equal(decode(packets[sync]).active_guid, wind)
    assert(packets.findLastIndex((p) => p.id === 5008) < sync && sync < packets.findIndex((p) => p.id === 6056))
    assert.deepEqual([row(199001).type, row(199012).type], [0, 1])
    assert.deepEqual([row(199001).pet_id, row(199012).pet_id], ['0', pet])
    assert.equal(f.state().pets.find((p) => p.guid === pet).hero_id, wind)
    const teams = f.state().player.group_mgrs.find((m) => m.type === 1).groups
    for (const id of [1, 2]) {
        const team = teams.find((g) => g.id === id)
        assert.equal(team.control, wind)
        assert.deepEqual(team.heros[0], { hero_id: wind, pet_id: pet })
    }
    assert.equal(
        teams.some((g) => g.heros.some((h) => h.hero_id === base)),
        false,
    )

    const saved = f.state()
    const rejects = (u64, code) => assert.throws(() => f.call('SwitchMainHeroForm', { u64 }), { code })
    rejects(wind, ErrorCode.FormAlreadyActive)
    rejects('1', ErrorCode.FormNotExist)
    assert.deepEqual(f.state(), saved)
    const entry = f.protocol.byName.get('CSProtoEnterGame')
    const login = f.game.dispatch(
        {},
        { id: entry.id, seq: 1, payload: f.protocol.encode(entry.req, { open_id: 'main-form' }) },
    )
    assert.equal(decode(login.find((p) => p.id === 6057)).active_guid, wind)
    assert.equal(row(199012).type, 1, 'login repair keeps the chosen form')
})

test('system 45 grants the second form once and a switch carries level and experience', (t) => {
    const f = achievementFixture('main-form-grant', ':memory:', { prepareTables })
    t.after(() => f.store.close())
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const heroes = () => f.state().player.heros_info.heros
    const row = (id) => heroes().find((h) => h.conf_id === id)
    const beat = () => f.call('GMCommand', { command: text('give'), args: [3, 1760000, 1].map(text) })
    beat()
    assert.equal(row(199012), undefined)
    assert.throws(() => f.call('SwitchMainHeroForm', { u64: row(199001).guid }), { code: ErrorCode.FunctionClosed })
    f.store.transact(f.session.id, 0, (s) => {
        s.player.basic_info.lv = 30
        Object.assign(
            s.player.heros_info.heros.find((h) => h.conf_id === 199001),
            { hero_lv: 20, hero_exp: 7 },
        )
    })
    const packets = beat()
    assert.deepEqual(
        packets.filter((p) => p.id === 6057).map((p) => decode(p).form_guids),
        [[row(199001).guid, row(199012).guid]],
    )
    assert.equal(row(199011), undefined, 'the other avatar stays unowned')
    beat()
    assert.equal(heroes().filter((h) => h.conf_id === 199012).length, 1)
    const grade = row(199012).hero_grade
    f.call('SwitchMainHeroForm', { u64: row(199012).guid })
    assert.deepEqual([row(199012).hero_lv, row(199012).hero_exp, row(199012).hero_grade], [20, 7, grade])
    const level = { finishCondition: '13002|20|1' }
    assert.equal(noviceTaskValue(f.tables, f.state(), level), 1, 'one character reaches the level once')
})

test('1.0 tables keep the only protagonist and reject 6056 without changes', (t) => {
    const f = achievementFixture('main-form-old')
    t.after(() => f.store.close())
    if (f.tables.find('system_unlock', 45)) return t.skip('these tables ship system 45')
    const before = f.state()
    const u64 = before.player.heros_info.heros[0].guid
    assert.throws(() => f.call('SwitchMainHeroForm', { u64 }), { code: ErrorCode.FunctionClosed })
    assert.deepEqual(f.state(), before)
})
