import test from 'node:test'
import assert from 'node:assert/strict'
import { technologyLinkPower } from '../src/currency.js'
import { manualTechnologies } from '../src/technology.js'
import { adminPanelFixture } from './helpers/admin-panel-fixture.js'

const FARMING = 2,
    ADVENTURE = 3
const LINK = 30116 // Level 30, behind six other nodes.
const setLevel = (level) => (state) => {
    state.player.basic_info.lv = level
}
const points = (state) => Number(state.player.attr_infos.attrs.find((row) => row.attr_id === 205).attr_val)

test('unlocking brings its prerequisites, reaches the client and can be taken back', async (t) => {
    const f = await adminPanelFixture(t),
        { tables } = f.server.game,
        name = 'admin-technology-online',
        id = f.create(name, setLevel(30)),
        client = await f.join(name),
        manual = new Map(manualTechnologies(tables).map((node) => [node.id, node]))
    const learned = () =>
        Object.keys(f.state(id).home.technology.levels)
            .map(Number)
            .filter((node) => manual.has(node))
            .sort((a, b) => a - b)
    const link = () => Number(f.state(id).player.attr_infos.attrs.find((row) => row.attr_id === 22).attr_val)
    const item = await f.item(id, 'technology', ADVENTURE)
    assert.equal(Object.keys(item.values).length, [...manual.values()].filter((n) => n.category === ADVENTURE).length)
    assert.equal(item.fields.find((field) => field.key === 'tech' + LINK).reason, undefined)
    assert.match(item.fields.find((field) => field.key === 'tech30097').reason, /60 级/)

    const available = points(f.state(id)),
        power = link()
    const saved = await f.change(id, 'technology', ADVENTURE, { ['tech' + LINK]: true })
    assert.equal(saved.status, 200, JSON.stringify(saved.data))
    assert.equal(saved.data.sync, 'enqueued')
    const wanted = new Set()
    const collect = (node) => {
        if (!manual.has(node) || wanted.has(node)) return
        wanted.add(node)
        manual.get(node).parents.forEach(collect)
    }
    collect(LINK)
    assert.deepEqual(
        learned(),
        [...wanted].sort((a, b) => a - b),
    )
    const cost = [...wanted].reduce((total, node) => total + manual.get(node).point, 0)
    assert.equal(points(f.state(id)), Math.max(0, available - cost))
    assert.equal(link() - power, technologyLinkPower(tables, f.state(id)))
    assert(link() > power)
    await client.barrier()
    const shown = f
        .received(client, 'CSProtoHomeSync')
        .flatMap((row) => row.technology ?? row.home?.technology ?? [])
        .at(-1)
    assert(shown, 'the home sync carries the technology tree')
    const list = shown.list.find((row) => row.type === ADVENTURE).list
    assert.equal(list.find((row) => row.subType === LINK).subLevel, 1)

    // The game goes on from there, and out of reach stays out of reach.
    const next = await client.call('HomeTechnologyLevelUp', { type: FARMING, subType: 22050 })
    assert.equal(next.frame.error, 0, JSON.stringify(next.data))
    assert.equal((await f.change(id, 'technology', ADVENTURE, { tech30097: true })).status, 400)
    assert.equal((await f.change(id, 'technology', ADVENTURE, { tech22050: false })).status, 400)

    const after = points(f.state(id)),
        root = await f.change(id, 'technology', ADVENTURE, { tech30118: false })
    assert.equal(root.status, 200, JSON.stringify(root.data))
    assert.deepEqual(learned(), [22050], 'everything that depended on it goes too')
    assert.equal(points(f.state(id)), after + cost)
    assert.equal(link(), power)
})

test('offline changes survive a login, clear in one step and never mix a node with its missing base', async (t) => {
    const f = await adminPanelFixture(t),
        { store } = f.server,
        name = 'admin-technology-offline',
        id = f.create(name, setLevel(60))
    const all = Object.fromEntries((await f.item(id, 'technology', FARMING)).fields.map(({ key }) => [key, true]))
    const saved = await f.change(id, 'technology', FARMING, all)
    assert.equal(saved.status, 200, JSON.stringify(saved.data))
    store.flushPending()
    const client = await f.join(name)
    await client.barrier()
    const shown = await f.item(id, 'technology', FARMING)
    assert(Object.values(shown.values).every(Boolean))
    assert.equal((await f.change(id, 'technology', FARMING, { tech22050: false })).status, 200)
    assert.equal((await f.change(id, 'technology', FARMING, { tech20071: true })).status, 200)
    const mixed = await f.change(id, 'technology', FARMING, { tech22050: false, tech20085: true })
    assert.equal(mixed.status, 400)
    assert.equal((await f.change(id, 'technology', FARMING, 'delete')).status, 200)
    assert.equal((await f.change(id, 'technology', FARMING, 'delete')).status, 409)
})
