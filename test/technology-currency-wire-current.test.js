import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { playerDataWire } from '../src/player-data-wire.js'
import { savedRow } from './helpers/committed-player.js'

test('6207 commits a single 6205 before ACK and preserves full 6102 for concurrent unlocks', () => {
    const f = petModelFixture('current-technology-open')
    const { protocol, call } = f,
        encode = protocol.encode
    const open = () => call('HomeTechnologyFirstOpen', { type: 1, subType: 11005 })
    const relevant = (packets) => packets.map((p) => p.id).filter((id) => [6102, 6205, 6207].includes(id))
    try {
        call('GMCommand', modelCommand('level', [6]))
        const before = f.state().home.technology
        assert.equal(before.levels[11005].isOpened, false)
        protocol.encode = function (type, ...args) {
            if (type === protocol.byId.get(6205).rsp) throw Error('first-open-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(open, /first-open-codec/)
        protocol.encode = encode
        assert.deepEqual(f.state().home.technology, before)
        const packets = open()
        assert.deepEqual(relevant(packets), [6205, 6207])
        const { info, sync_type } = protocol.decode(
            protocol.byId.get(6205).rsp,
            packets.find((p) => p.id === 6205).payload,
        )
        assert.notEqual(sync_type, 1)
        assert.equal(info.list.length, 1)
        assert.equal(info.list[0].type, 1)
        assert.deepEqual(
            info.list[0].list.map((n) => [n.subType, n.subLevel, n.maxSubLevel, n.isOpened]),
            [[11005, 1, 1, true]],
        )
        assert.equal(f.state().home.technology.spent, before.spent)
        assert.deepEqual(relevant(open()), [6207])
        const login = call('EnterGame', { open_id: f.name }, {})
        const tech = protocol.decode(protocol.byId.get(6102).rsp, login.find((p) => p.id === 6102).payload).technology
        assert.equal(tech.list.flatMap((group) => group.list).find((n) => n.subType === 11005).isOpened, true)
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = 10
        })
        assert.deepEqual(relevant(call('HomeTechnologyFirstOpen', { type: 2, subType: 22010 })), [6102, 6207])
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})

test('current shared technology wallet survives earning study rollback and relog without legacy currency205 publication', () => {
    const f = petModelFixture('technology-currency-wire-current'),
        { protocol } = f,
        encode = protocol.encode
    const entry = (name) => protocol.byName.get('CSProto' + name)
    const reply = (packets, name) => {
        const e = entry(name),
            packet = packets.find((p) => p.id === e.id)
        assert(packet, name)
        return protocol.decode(e.rsp, packet.payload)
    }
    const balance = (state) => Number(state.player.attr_infos.attrs.find((a) => a.attr_id === 205).attr_val)
    const checkPlayer = (data, state) => {
        assert(!data.attr_infos.attrs.some((a) => a.attr_id === 205))
        for (const id of [2, 3, 22])
            assert.deepEqual(
                data.attr_infos.attrs.find((a) => a.attr_id === id),
                state.player.attr_infos.attrs.find((a) => a.attr_id === id),
            )
    }
    try {
        checkPlayer(reply(f.entryPackets, 'EnterGame').data, f.state())
        assert.equal(reply(f.entryPackets, 'HomeSync').technology.point, balance(f.state()))
        const level = f.call('GMCommand', modelCommand('level', [6]))
        checkPlayer(reply(level, 'SyncPlayerData'), f.state())
        assert.equal(reply(level, 'HomeSync').technology.point, 1)
        const before = f.state()
        protocol.encode = function (name, value) {
            if (name === entry('HomeSync').rsp) throw Error('technology wire rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('GMCommand', modelCommand('level', [7])), /technology wire rollback/)
        protocol.encode = encode
        assert.deepEqual(f.state(), before)
        const earned = f.call('GMCommand', modelCommand('level', [7])),
            expected = 1 + f.tables.find('home_technology_level', 7).technologyCount
        assert.equal(balance(f.state()), expected)
        assert.equal(reply(earned, 'HomeSync').technology.point, expected)
        checkPlayer(reply(earned, 'SyncPlayerData'), f.state())
        const study = f.call('HomeTechnologyLevelUp', { type: 1, subType: 10020 }),
            tech = reply(study, 'HomeSync').technology
        assert.equal(tech.point, expected - 1)
        assert.equal(tech.totalPoint, expected)
        assert.equal(balance(f.state()), expected - 1)
        assert.equal(f.state().home.technology.levels[10020].level, 1)
        const raw = f.state().player,
            saved = structuredClone(raw)
        for (let i = 0; i < 2; i++) {
            const packet = f.game.packet('CSProtoSyncPlayerData', raw)
            checkPlayer(protocol.decode(entry('SyncPlayerData').rsp, packet.payload), { player: raw })
        }
        assert.deepEqual(raw, saved, 'Projection must not remove the persisted wallet')
        assert.deepEqual(playerDataWire('cs.SCCreatePlayer', { data: raw }).data, playerDataWire('cs.PlayerData', raw))
        assert.equal(playerDataWire('cs.UnrelatedActor', raw), raw, 'Combat attributes are a separate namespace')
        assert.throws(() => f.game.packet('CSProtoSyncPlayerData', { ...raw, invalid_player_field: true }))
        const relog = f.call('EnterGame', { open_id: f.name }, {})
        checkPlayer(reply(relog, 'EnterGame').data, f.state())
        assert.equal(reply(relog, 'HomeSync').technology.point, expected - 1)
        f.store.flushPending()
        const persisted = JSON.parse(savedRow(f.store, f.session.id).state)
        assert.equal(balance(persisted), expected - 1)
        assert.equal(persisted.home.technology.pointLedger.extraTotal, 0)
        assert.equal(persisted.home.technology.spent, 1)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
