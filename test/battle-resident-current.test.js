import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { BattleResident } from '../src/battle-resident.js'
import { hitSpFixture } from './combat-hit-sp-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { breakActor } from '../src/combat-break-properties.js'
import { syncLinkPower } from '../src/currency.js'
import { setGmBattleBoost, withGmBattleSession } from '../src/gm-session-battle.js'
import { sameData, copyData, freezeData } from '../src/plain-data.js'
import { Tables, seedPlayer } from '../src/player.js'
import { refreshTaskProgress } from '../src/tasks.js'

const tables = new Tables(path.resolve(import.meta.dirname, '../../Tables/Tables'))
// A report replaces these containers and shares everything below them.
const fork = (base) => ({
    ...base,
    player: {
        ...base.player,
        basic_info: { ...base.player.basic_info },
        heros_info: { ...base.player.heros_info },
    },
    world: { ...base.world },
    combat: { ...base.combat, entities: { ...base.combat?.entities } },
})
const account = () => {
    const state = seedPlayer(tables, 1001, 'battle-resident')
    state.combat ??= { map_id: state.world.map_id, entities: {} }
    return state
}

test('a derived value is reused until one of its recorded inputs changes', () => {
    const resident = new BattleResident(),
        base = {
            player: { basic_info: { lv: 3 } },
            world: { map_id: 1, x: 0 },
            combat: { entities: {} },
            ornaments: [],
        }
    let runs = 0
    const compute = (state) => {
        runs++
        return { lv: state.player.basic_info.lv, map: state.world.map_id, worn: state.ornaments.length }
    }
    resident.begin(7, base)
    const first = resident.derive('sheet', fork(base), compute)
    const moved = fork(base)
    moved.world.x = 5
    assert.equal(resident.derive('sheet', moved, compute), first)
    assert.equal(runs, 1)
    // Inputs are checked against the draft, including changes made this request.
    const levelled = fork(base)
    levelled.player.basic_info.lv = 4
    assert.equal(resident.derive('sheet', levelled, compute).lv, 4)
    // That draft was never published, so its result must not be retained.
    assert.equal(resident.derive('sheet', fork(base), compute).lv, 3)
    assert.equal(resident.derive('sheet', { ...fork(base), ornaments: [1] }, compute).worn, 1)
    assert.equal(resident.derive('sheet', fork(base), compute, 'external').lv, 3)
    const before = runs
    resident.begin(8, base)
    resident.derive('sheet', fork(base), compute, 'external')
    assert.equal(runs, before + 1, 'another account starts empty')
})

test('writers, listings and failures are never retained', () => {
    const resident = new BattleResident(),
        base = { player: {}, world: {}, combat: { entities: { 1: { hp: 1 } } } }
    resident.begin(1, base)
    let runs = 0
    const list = (state) => (runs++, Object.keys(state.combat.entities).length)
    assert.equal(resident.derive('list', fork(base), list), 1)
    const grown = fork(base)
    grown.combat.entities[2] = { hp: 1 }
    assert.equal(resident.derive('list', grown, list), 2)
    const write = (state) => {
        state.touched = (state.touched ?? 0) + 1
        return false
    }
    const draft = fork(base)
    write(draft)
    resident.settle('write', draft, write)
    assert.equal(draft.touched, 1, 'recording cannot write to the draft')
    assert.equal(resident.settled('write', fork(base), write), false)
    const fail = () => {
        throw Error('original failure')
    }
    assert.throws(() => resident.derive('fail', fork(base), fail), /original failure/)
})

test('hero sheets follow every equipment, level and GM input', () => {
    const base = account(),
        session = { id: base.player.basic_info.id, entered: true },
        resident = new BattleResident(),
        uuid = base.player.heros_info.heros[0].guid
    const sheet = (state, battleResident) =>
        withGmBattleSession(tables, session, () => {
            const c = { id: session.id, state, tables, battleResident }
            return structuredClone(breakActor(c, uuid))
        })
    const same = (state, label) => {
        resident.begin(session.id, state)
        assert.deepEqual(sheet(fork(state), resident), sheet(fork(state)), label)
        assert.deepEqual(sheet(fork(state), resident), sheet(fork(state)), label + ' reused')
    }
    BattleResident.verify = true
    try {
        same(base, 'initial')
        const initial = sheet(base)
        const level = copyData(base)
        level.player.heros_info.heros[0].hero_lv += 5
        same(level, 'level')
        assert.notDeepEqual(sheet(level).bases, initial.bases)
        const soul = copyData(base),
            worn = soul.player.soulessence_infos.soulessences.find(
                (row) => row.guid === soul.player.heros_info.heros[0].wguid,
            )
        if (worn) {
            worn.lv += 1
            same(soul, 'soul')
            assert.notDeepEqual(sheet(soul).bases, initial.bases)
        }
        withGmBattleSession(tables, session, () => setGmBattleBoost({ id: session.id, tables }, true))
        const boosted = sheet(fork(base), resident)
        assert.deepEqual(boosted, sheet(fork(base)))
        assert.notDeepEqual(boosted.bases, initial.bases)
    } finally {
        BattleResident.verify = false
    }
})

test('a settled task refresh runs again after a relevant change', () => {
    const base = account()
    refreshTaskProgress(tables, base)
    freezeData(base.tasks)
    const resident = new BattleResident(),
        observe = (state) => refreshTaskProgress(tables, state).length > 0
    resident.begin(1, base)
    const draft = fork(base)
    assert.equal(observe(draft), false)
    resident.settle('tasks', draft, observe)
    assert.equal(resident.settled('tasks', fork(base), observe), true)
    assert.equal(resident.settled('tasks', { ...fork(base), tasks: copyData(base.tasks) }, observe), false)
})

test('unchanged link power leaves its ledger alone', () => {
    const state = account()
    syncLinkPower(tables, state)
    const ledger = state.linkPowerLedger,
        value = JSON.stringify(state.player.attr_infos)
    assert.equal(syncLinkPower(tables, state), false)
    assert.equal(state.linkPowerLedger, ledger)
    state.player.basic_info.lv += 1
    if (syncLinkPower(tables, state)) assert.notEqual(state.linkPowerLedger, ledger)
    else assert.equal(JSON.stringify(state.player.attr_infos), value)
})

test('plain comparison matches copied data and notices every difference', () => {
    const source = { a: [1, { b: null }], c: 'x' }
    assert.equal(sameData(source, copyData(source)), true)
    for (const other of [
        { a: [1, { b: 0 }], c: 'x' },
        { a: [1], c: 'x' },
        { a: { 0: 1 }, c: 'x' },
        { ...source, d: 1 },
    ])
        assert.equal(sameData(source, other), false)
})

test('resident enemy spawns survive a new draft but follow every spawn input', () => {
    const f = hitSpFixture('battle-resident-spawns')
    try {
        f.hit()
        const state = f.state(),
            id = f.targets[0],
            { spawns } = new BattleResident(),
            get = () => enemyDefinition(f.tables, state, id, spawns),
            first = get(),
            changed = (label) => {
                assert.notEqual(get(), first, label)
                assert.deepEqual(get(), enemyDefinition(f.tables, state, id), label)
            }
        state.combat = { ...state.combat, entities: { ...state.combat.entities } }
        assert.equal(get(), first)
        const { level } = state.combat.entities[id]
        state.combat.entities[id] = { ...state.combat.entities[id], level: first.level + 1 }
        changed('level')
        state.combat.entities[id] = { ...state.combat.entities[id], level }
        state.combat.runtimeEpoch++
        changed('epoch')
        state.combat.enemyActivations = structuredClone(state.combat.enemyActivations)
        changed('activation')
        const key = state.world.map_id + ':' + first.object_id
        state.worldObjects = {
            ...state.worldObjects,
            [key]: { expand_data: { battle_group: { monsters: [{ enemy_pack: 0x7fffffff }] } } },
        }
        assert.equal(get(), null)
    } finally {
        f.close()
    }
})
