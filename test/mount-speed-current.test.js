import test from 'node:test'
import assert from 'node:assert/strict'
import { mountLifecycleFixture, mountProtocol as protocol, mountTables as tables } from './mount-lifecycle-fixture.js'
import { seedPlayer } from '../src/player.js'
import { petModules } from '../src/battle.js'
import { productionWorkGameFixture } from './production-work-game-fixture.js'
import { createPets } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import policy from '../configs/production-work-policy.json' with { type: 'json' }

function speed(packets, guid) {
    const packet = packets.find((p) => p.id === 10006)
    assert(packet)
    assert(packets.indexOf(packet) < packets.findIndex((p) => p.id === 9103))
    assert(packets.indexOf(packet) < packets.findIndex((p) => p.id === 9117))
    const { heros } = protocol.decode(protocol.byId.get(10006).rsp, packet.payload)
    assert.equal(heros.length, 1)
    assert.equal(heros[0].hero_guid, guid)
    assert.deepEqual(
        heros[0].modules.map((m) => m.module_type),
        [6],
    )
    return Object.fromEntries(
        heros[0].modules[0].sub_modules[0].attrs.attrs.map((a) => [a.attr_id, Number(a.attr_val)]),
    )
}

test('10006 keeps fractional move costs separate from speed and the 9120 satiety ledger', () => {
    const state = seedPlayer(tables, 1, 'mount-move-cost')
    const pets = [500072, 500297, 500068].map((id) => createPets(tables, state, id, 1, 1001, () => 0)[0])
    const before = pets.map((p) => p.satiety_val)
    const packet = protocol.byId.get(10006).rsp
    const project = () => {
        const heros = pets.map((p) => petModules(tables, state, p, []))
        const data = protocol.decode(packet, protocol.encode(packet, { heros }))
        return data.heros.map((actor) => {
            const attrs = actor.modules.find((m) => m.module_type === 4).sub_modules[0].attrs.attrs
            assert(!attrs.some((a) => a.attr_id === 35 || a.attr_id === 36))
            return attrs
                .filter((a) => a.attr_id >= 601 && a.attr_id <= 604 && Number(a.attr_val))
                .map((a) => [a.attr_id, Number(a.attr_val)])
        })
    }
    // 星鳐 has independent flight and swimming costs in the same template.
    const expected = [
        [[601, 800]],
        [[602, 700]],
        [
            [602, 900],
            [603, 700],
        ],
    ]
    assert.deepEqual(project(), expected)
    assert.deepEqual(project(), expected, 'do not scale a cached template twice')
    assert.deepEqual(
        pets.map((p) => p.satiety_val),
        before,
    )
})

test('9117 publishes only the current mount speed before each fresh ride, including an identical remount', () => {
    const f = mountLifecycleFixture('speed-module-remount')
    try {
        f.call('GMCommands', { cmds: [{ command: Buffer.from('give 5 500297 1').toString('base64') }] })
        const guid = f.guid(500297)
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(
                s.pets.find((p) => p.guid === guid),
                { speed: 10000, satiety_val: 59 },
            )
        })
        const expected = { 35: 34999, 36: 42000 }
        assert.deepEqual(speed(f.mount(guid), guid), expected)
        assert(!f.mount(guid).some((p) => p.id === 10006))
        assert(!f.leave().some((p) => p.id === 10006))
        assert.deepEqual(speed(f.mount(guid), guid), expected)
    } finally {
        f.store.close()
    }
})

test('active mount speed follows satiety, training and feeding without changing the permanent actor', () => {
    const f = productionWorkGameFixture('mount-speed-bands', { productionWorkPolicy: policy })
    try {
        const [wolf, chick] = f.edit((s) => {
            s.player.basic_info.lv = 60
            for (const parent of [30116, 30068]) s.home.technology.levels[parent] = { level: 1, lastTime: 0 }
            return [
                [500022, 30],
                [500297, 10],
            ].map(([id, satiety]) => {
                grantRewards(f.tables, s, [{ itemtype: 25, itemid: f.tables.find('mount', id).unlock, itemnum: 1 }])
                const [pet] = createPets(f.tables, s, id, 1)
                Object.assign(pet, { speed: 10000, satiety_val: satiety, talent_id: [] })
                return pet.guid
            })
        })
        const read = (packets, guid) => {
            const rows = packets
                .filter((p) => p.id === 10006)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(10006).rsp, p.payload).heros)
            const mods = rows
                .filter((r) => r.hero_guid === guid)
                .flatMap((r) => r.modules)
                .filter((m) => m.module_type === 6)
            assert.equal(mods.length, 1)
            return Object.fromEntries(mods[0].sub_modules[0].attrs.attrs.map((a) => [a.attr_id, Number(a.attr_val)]))
        }
        const ride = (arg) => f.call('WorldMapPlayerStatus', { status: 1, arg })
        const dash = () => f.call('WorldMapPlayerPlayerAction', { action: 2 })
        const learn = (subType) => f.call('HomeTechnologyLevelUp', { type: 3, subType })
        f.call('PetSetRoulettePos', { guid: wolf, pos: 1 })
        f.call('PetSetRoulettePos', { guid: chick, pos: 2 })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        assert.deepEqual(read(ride(wolf), wolf), { 35: 79999, 36: 96000 })
        assert.deepEqual(read(dash(), wolf), { 35: 63999, 36: 76800 })
        assert(!dash().some((p) => p.id === 10006), 'no redundant update within a band')
        assert.deepEqual(read(learn(30091), wolf), { 35: 67199, 36: 80640 })
        assert.deepEqual(read(learn(30075), wolf), { 35: 70399, 36: 84480 })
        const swap = ride(chick)
        assert.deepEqual(read(swap, wolf), { 35: 79999, 36: 96000 })
        assert.deepEqual(read(swap, chick), { 35: 30799, 36: 36960 })
        assert.deepEqual(read(dash(), chick), { 35: 19249, 36: 23100 })
        const feed = f.call('UseItem', { itemid: 9002901, num: 1, args: ['1', chick] })
        assert.deepEqual(read(feed, chick), { 35: 38499, 36: 46200 })
        const profiles = feed
            .filter((p) => p.id === 6517)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).pet_infos.pets)
        assert.deepEqual(
            profiles.map((p) => p.guid),
            [chick],
        )
        const speedRows = feed
            .filter((p) => p.id === 10006)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).heros)
        assert.deepEqual(
            speedRows.map((p) => [p.hero_guid, p.modules.map((m) => m.module_type)]),
            [[chick, [6]]],
        )
        assert(!feed.some((p) => p.id === 6547))
        const leave = f.call('WorldMapPlayerStatus', { status: 0, arg: '0' })
        assert.deepEqual(read(leave, chick), { 35: 34999, 36: 42000 })
        assert.equal(f.state().pets.find((p) => p.guid === chick).speed, 10000)
        ride(wolf)
        const login = f.game.dispatch({}, f.frame('EnterGame', { open_id: 'mount-speed-bands' }))
        assert.deepEqual(read(login, wolf), { 35: 70399, 36: 84480 })
        assert.deepEqual(read(login, chick), { 35: 34999, 36: 42000 })
    } finally {
        f.close()
    }
})
