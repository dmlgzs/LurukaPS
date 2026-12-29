import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareActorAttributes, syncBattle } from '../src/battle.js'
import { CombatLayout } from '../src/combat-layout.js'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { petData } from '../src/pets.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { optimizeSyncPackets } from '../src/sync-delta.js'
import { warmUp } from '../src/warmup.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    start = 1797359061

function player(t, pets = 0) {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, {
            rng: (min, max) => (max === undefined ? 0 : min),
            clock: () => start,
            arenaClockMs: () => start * 1000,
        }),
        session = { token: '0'.repeat(48) }
    t.after(() => store.close())
    let seq = 0
    const send = (name, value = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: entry.id,
            seq: ++seq,
            payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0),
        })
    }
    send('Login', { open_id: 'scene' })
    store.setOnline(session.id, true, session.token)
    send('EnterGame', { open_id: 'scene' })
    store.transact(session.id, 0, (state) => {
        for (let i = 0; i < pets; i++) {
            const guid = String((2n << 56n) | (BigInt(1000 + i) << 32n) | BigInt(session.id))
            state.pets.push(petData(tables, 500306, guid, 1 + (i % 50)))
        }
    })
    send('MapLoadFinish')
    return { store, game, session, send, state: () => store.load(session.id).state }
}
const points = (map) => tables.get('world_borthpos').filter((row) => row.cityId === map)

test('a new scene gets everyone but the unchanged pets outside the formations', () => {
    const id = (kind, n) => String((kind << 56n) | (n << 32n) | 1n),
        row = (guid, type, value) => ({
            hero_guid: guid,
            hero_conf_id: 500001,
            type,
            modules: [
                {
                    module_type: 4,
                    sub_modules: [
                        {
                            sub_module_id: 0,
                            attrs: {
                                attrs: Array.from({ length: 30 }, (_, i) => ({ attr_id: i + 1, attr_val: value })),
                            },
                            skills: { skills: [] },
                        },
                    ],
                },
            ],
        }),
        packet = (name, value) => {
            const entry = protocol.byName.get(name)
            return { id: entry.id, payload: protocol.encode(entry.rsp, value) }
        },
        hero = id(1n, 1n),
        [carried, idle, other, trial] = [id(2n, 1n), id(2n, 2n), id(2n, 3n), id(9n, 4n)],
        session = { id: 1 },
        values = Object.fromEntries([hero, carried, idle, other, trial].map((guid) => [guid, '5'])),
        rows = () => Object.entries(values).map(([guid, value]) => row(guid, guid === hero ? 1 : 2, value)),
        attributes = (list) => packet('CSProtoHeroAttrInfoSync', { heros: list }),
        scene = packet('CSProtoWorldMapSync', { cmd: 256, map_id: 100 }),
        sent = (packets, name) =>
            optimizeSyncPackets(protocol, session, packets, name)
                .filter((x) => x.id === protocol.byName.get('CSProtoHeroAttrInfoSync').id)
                .flatMap((x) => protocol.decode(protocol.byId.get(x.id).rsp, x.payload).heros.map((y) => y.hero_guid)),
        always = [hero, carried, trial].sort(),
        enter = () => sent([scene, attributes(rows())], 'CSProtoEnterWorldMap').sort()
    const groups = packet('CSProtoSyncPlayerData', {
        group_mgrs: [{ type: 1, cur_group: 1, groups: [{ id: 1, heros: [{ hero_id: hero, pet_id: carried }] }] }],
    })
    assert.equal(sent([groups, attributes(rows())], 'CSProtoEnterGame').length, 5)
    assert.deepEqual(enter(), always)
    // A scene that lists only the team does not forget the others.
    assert.deepEqual(sent([scene, attributes([row(hero, 1, '5')])], 'CSProtoCampaignQuit'), [hero])
    assert.deepEqual(enter(), always)
    values[idle] = '6'
    assert.deepEqual(enter(), [...always, idle].sort())
    assert.deepEqual(enter(), always)
    // What a ride or a removal changed on the client is sent again.
    sent([attributes([{ hero_guid: other, hero_conf_id: 500001, type: 2, modules: [{ module_type: 6 }] }])], 'ride')
    assert.deepEqual(enter(), [...always, other].sort())
    optimizeSyncPackets(protocol, session, [packet('CSProtoPetInfoSync', { pet_infos: { guid: [idle] } })], 'x')
    assert.deepEqual(enter(), [...always, idle].sort())
    // Another login starts with an empty client.
    assert.equal(sent([scene, attributes(rows())], 'CSProtoEnterGame').length, 5)
})

test('a teleport on the same map saves its fields alone and reads back the same', (t) => {
    const { store, session, send, state } = player(t),
        { map_id } = state().world,
        fields = t.mock.method(CombatLayout.prototype, 'packFields')
    CombatLayout.verifyCarried = true
    t.after(() => (CombatLayout.verifyCarried = false))
    const targets = points(map_id).slice(0, 4)
    assert(targets.length > 1)
    // The first save after connecting is always a whole one.
    send('EnterWorldMap', { map_id, point_id: targets.at(-1).id })
    send('MapLoadFinish')
    for (const point of targets) {
        const before = fields.mock.callCount()
        send('EnterWorldMap', { map_id, point_id: point.id })
        assert(
            fields.mock.calls
                .slice(before)
                .some((call) => call.result && call.arguments[4].join().includes('point_id')),
        )
        const { world } = state(),
            saved = store.db.prepare('SELECT * FROM players WHERE account_id=?').get(session.id)
        assert.equal(world.point_id, point.id)
        assert.equal(saved.point_id, point.id)
        assert.deepEqual(world.pos, tables.position(point).pos)
        assert.equal(saved.pos_x, world.pos.x)
    }
})

test('attributes prepared after the login are those a scene change sends', (t) => {
    const { store, session, state, send } = player(t, 60),
        before = JSON.stringify(state()),
        revision = store.load(session.id).revision
    let from = 0,
        turns = 0
    while (from !== undefined) {
        const next = store.read(session.id, (saved) => prepareActorAttributes({ tables, protocol, state: saved }, from))
        assert(next === undefined || next > from)
        from = next
        assert(++turns < 20)
    }
    assert(turns > 1)
    assert.equal(JSON.stringify(state()), before)
    assert.equal(store.load(session.id).revision, revision)
    const encoded = t.mock.method(Protocol.prototype, 'encodeRow'),
        { map_id } = state().world,
        attributes = (packets) =>
            packets.filter((x) => x.id === protocol.byName.get('CSProtoHeroAttrInfoSync').id).map((x) => x.payload)
    const first = attributes(send('EnterWorldMap', { map_id, point_id: points(map_id)[0].id }))
    assert(encoded.mock.callCount() < 10, String(encoded.mock.callCount()))
    // The same attributes calculated without anything prepared.
    const plain = [],
        saved = state()
    syncBattle({ tables, state: saved, id: session.id, now: start, push: (name, value) => plain.push([name, value]) })
    const rows = (payload) =>
            protocol
                .decode(protocol.byName.get('CSProtoHeroAttrInfoSync').rsp, payload)
                .heros.toSorted((a, b) => (a.hero_guid < b.hero_guid ? -1 : 1)),
        expected = plain.find(([name]) => name === 'CSProtoHeroAttrInfoSync')[1]
    assert(rows(first[0]).length >= 60)
    assert.deepEqual(
        rows(first[0]),
        rows(protocol.encode(protocol.byName.get('CSProtoHeroAttrInfoSync').rsp, expected)),
    )
})

test('the preparation stops with the connection', async (t) => {
    const { game, session } = player(t, 60)
    let turns = 0
    await game.prepareActors(session, async () => {
        if (++turns === 2) throw Error('Player connection replaced')
    })
    assert.equal(turns, 2)
})

test('the rehearsal teleports and visits a dungeon without touching the live save', async (t) => {
    const { store, session } = player(t),
        seen = [],
        dump = () => JSON.stringify(store.db.prepare('SELECT * FROM players').all())
    store.transact(session.id, 0, (state) => {
        state.player.basic_info.lv = 60
        state.world.points = points(state.world.map_id).map((row) => row.id)
    })
    const before = dump()
    const createGame = (database) => {
        const game = new Game(protocol, database, tables, { clock: () => start }),
            dispatch = game.dispatch
        game.dispatch = async function (owner, frame, ...rest) {
            const packets = await dispatch.call(this, owner, frame, ...rest)
            seen.push(protocol.byId.get(frame.id).name.slice(7))
            return packets
        }
        return game
    }
    assert.equal(await warmUp({ protocol, store, createGame, logger: {} }), true)
    for (const name of ['WorldPoint', 'EnterWorldMap', 'TeachStart', 'EnterDungeonScene', 'CampaignQuit'])
        assert(seen.includes(name), name)
    assert.equal(dump(), before)
})
