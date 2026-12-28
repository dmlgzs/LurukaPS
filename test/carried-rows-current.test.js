import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CombatLayout } from '../src/combat-layout.js'
import { readDraftField } from '../src/dirty-rows.js'
import { Store } from '../src/store.js'

const byId = (count, make) => Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i + 1), make(i + 1)]))
const seed = () => ({
    player: {
        basic_info: { id: 1, lv: 20 },
        settings: { quality: 3 },
        heros_info: {
            heros: [],
            battle_infos: [1, 2, 3].map((id) => ({ hero_id: String(id), hp: id * 10, sp: 0, alive_state: 0 })),
        },
    },
    pets: [],
    ornaments: [],
    storyIds: [4, 5, 6],
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
    home: {
        stage: 1,
        inventory: [1, 2, 3].map((id) => ({ build_id: id, total_num: id, used_num: 0 })),
        builds: [
            { guid: 11, build_id: 1, build_type: 24, status: 1 },
            { guid: 12, build_id: 2, build_type: 24, status: 1 },
        ],
    },
    petSkills: byId(4, (id) => ({ level: id })),
    readingBooks: { 7: { page: 1 } },
    retiredTrialActors: ['11', '12'],
    taskEvents: { '5:0:1:2': { done: true }, '5:0:1:3': { done: true } },
    combat: {
        map_id: 100,
        runtimeEpoch: 4,
        entities: byId(5, (id) => ({ hp: id })),
        bullets: byId(5, (id) => ({ owner: String(id) })),
        breakValues: byId(5, (id) => id),
        elements: byId(60, (id) => ({ op: 1, uniqueId: String(id), tar_id: '9' })),
        serverBreakHurtReceipts: byId(70, () => true),
        heroCooldowns: { actors: { 1: { 9: { at: 1 } }, 2: { 9: { at: 2 } } }, paused_at_ms: 5 },
        combo: { count: 3 },
    },
})
function open(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carried-rows-')),
        file = path.join(dir, 'test.sqlite'),
        store = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 })
    CombatLayout.verifyCarried = Store.verifyAccepted = true
    t.after(async () => {
        CombatLayout.verifyCarried = Store.verifyAccepted = false
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    store.login('carried', seed)
    store.setOnline(1, true, 'first')
    const state = store.load(1).state
    return { store, file, expected: state }
}
// One committed request. Applies the same edit to a plain copy, and compares
// that with what a new process reads from the file. Returns the written rows.
async function save({ store, file, expected }, t, change = () => {}) {
    const pack = CombatLayout.prototype.pack
    let written
    const spy = t.mock.method(CombatLayout.prototype, 'pack', function (...args) {
        const snap = pack.apply(this, args)
        written ??= [...snap.changes.rows, ...snap.changes.collections].map(([kind, key]) => kind + '/' + key)
        return snap
    })
    await store.transact(1, 1, change, { local: true, managedRows: true, commitOwner: () => true })
    // A combo or a running total waits for the timed save.
    await store.flushDeferred()
    spy.mock.restore()
    change(expected)
    const reader = new Store(file, { readonly: true })
    try {
        assert.deepEqual(reader.load(1).state, JSON.parse(JSON.stringify(expected)))
    } finally {
        reader.close()
    }
    return written
}

test('untouched values are not written again and later edits are still stored', async (t) => {
    const player = open(t)
    // The first saves record what each untouched value was stored as.
    for (let i = 0; i < 3; i++) await save(player, t, (state) => void state.world.pos.x++)
    const changes = [
        [(state) => void (state.combat.entities[3].hp = 99), ['entities/3']],
        [(state) => void delete state.combat.bullets[2], ['bullets/2']],
        [(state) => void (state.combat.breakValues[9] = 4), ['breakValues/9']],
        [(state) => void (state.combat.heroCooldowns.paused_at_ms = 8), ['heroCooldowns/paused_at_ms']],
        [(state) => void (state.player.heros_info.battle_infos[1].hp = 1), ['vital/2']],
        [(state) => void (state.readingBooks[7].page = 2), ['ext.root/readingBooks']],
        [(state) => void delete state.taskEvents['5:0:1:2'], ['taskEvents/5:0:1:2']],
        [(state) => void (state.combat.combo = { count: 4 }), ['checkpoint/combo']],
    ]
    for (const [change, rows] of changes) {
        assert.deepEqual(await save(player, t, change), rows)
        assert.deepEqual(await save(player, t, (state) => void state.world.pos.x++), [])
        assert.deepEqual(await save(player, t, (state) => void state.world.pos.x++), [])
    }
})

test('removing, adding back and reordering fields keeps the stored order', async (t) => {
    const player = open(t)
    for (let i = 0; i < 3; i++) await save(player, t, (state) => void state.world.pos.x++)
    await save(player, t, (state) => {
        const { readingBooks } = state
        delete state.readingBooks
        state.newcomer = { a: 1 }
        state.readingBooks = readingBooks
    })
    await save(player, t, (state) => void state.world.pos.x++)
    await save(player, t, (state) => void delete state.petSkills)
    await save(player, t, (state) => void (state.petSkills = { 1: { level: 1 } }))
    await save(player, t, (state) => void (state.home.builds = state.home.builds.slice(1)))
    await save(player, t, (state) => void (state.home.inventory[2].total_num = 7))
    await save(player, t, (state) => void state.storyIds.push(7))
    await save(player, t, (state) => void (state.retiredTrialActors = []))
    await save(player, t, (state) => void delete state.combat)
    await save(player, t, (state) => void state.world.pos.x++)
})

test('a reconnect or a rolled back request never leaves an older result behind', async (t) => {
    const player = open(t),
        { store } = player
    for (let i = 0; i < 3; i++) await save(player, t, (state) => void state.world.pos.x++)
    assert.throws(
        () =>
            store.transact(
                1,
                1,
                (state) => {
                    state.combat.entities[1].hp = 500
                    throw Error('rejected')
                },
                { local: true, managedRows: true, commitOwner: () => true },
            ),
        /rejected/,
    )
    assert.deepEqual(await save(player, t, (state) => void state.world.pos.x++), [])
    store.setOnline(1, false)
    store.setOnline(1, true, 'second')
    await save(player, t, (state) => void state.world.pos.x++)
    assert.deepEqual(await save(player, t, (state) => void (state.combat.entities[1].hp = 6)), ['entities/1'])
})

test('the comparison mode reports a write into a borrowed value', async (t) => {
    const player = open(t),
        { store } = player
    for (let i = 0; i < 3; i++) await save(player, t, (state) => void state.world.pos.x++)
    assert.throws(
        () =>
            store.transact(1, 1, (state) => void (readDraftField(state.combat, 'entities')[2].hp = 777), {
                local: true,
                managedRows: true,
                commitOwner: () => true,
            }),
        /Reused rows differ from a full save/,
    )
})
