import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { gmHeroRewards } from '../src/gm-roster-catalogue.js'
import { heroModules, petModules, heroBattleLimits } from '../src/battle.js'
import { currentModuleProperties } from '../src/current-owned-properties.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { releaseGmBattleSession, withoutGmBattleBoost } from '../src/gm-session-battle.js'
import { savedRow } from './helpers/committed-player.js'

test('session GM adds exactly10000 only to active actors, follows formation and survives neither rollback nor reconnect', () => {
    const f = petModelFixture('solo-session-statboost'),
        gm = (text) => f.call('GMCommand', modelCommand(text, [])),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        snapshot = (state = f.state()) => {
            const heroes = state.player.heros_info.heros.map((hero) => heroModules(f.tables, state, hero))
            return [...heroes, ...state.pets.map((pet) => petModules(f.tables, state, pet, heroes))]
        },
        values = (info) =>
            new Map(
                currentModuleProperties(f.tables, info, info.type === 2)
                    .filter((row) => [1, 3, 5].includes(row.attrId))
                    .map((row) => {
                        const component = (type) => row.attr_values.find((v) => v.attr_type === type).value
                        return [row.attrId, component(0) * (1 + component(2)) + component(1)]
                    }),
            ),
        compare = (before, after, selected) => {
            for (const info of before) {
                const next = after.find((row) => row.hero_guid === info.hero_guid)
                assert(next)
                for (const [id, amount] of values(info))
                    assert.equal(values(next).get(id) - amount, selected.has(info.hero_guid) ? 10000 : 0)
            }
        }
    try {
        const first = f.state().player.heros_info.heros[0],
            reward = gmHeroRewards(f.tables, f.state())[0]
        assert(reward)
        f.call('GMCommand', modelCommand('give', [reward.itemtype, reward.itemid, 1]))
        const other = f.state().player.heros_info.heros.find((hero) => hero.guid !== first.guid),
            pet = f.owned(500306)
        f.call('WearPet', { hero_guid: first.guid, pet_guid: pet.guid })
        f.call('QuickChangeGroupInfo', { type: 1, id: 2, infos: [{ hero_guid: other.guid }] })
        const normal = snapshot(),
            hp = f.state().player.heros_info.battle_infos.find((row) => row.hero_id === first.guid).hp,
            peer = {}
        f.call('EnterGame', { open_id: 'solo-session-statboost-peer' }, peer)
        const peerState = f.store.load(peer.id).state,
            peerBefore = snapshot(peerState)
        const publisher = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoHeroAttrInfoSync') throw Error('injected-statboost-encoding')
                return publisher.call(this, name, ...args)
            }
            assert.throws(() => gm('statboost'), /injected-statboost-encoding/)
        } finally {
            f.game.packet = publisher
        }
        compare(normal, snapshot(), new Set())
        assert.throws(
            () => f.call('GMCommands', { cmds: [modelCommand('statboost', []), modelCommand('unknown-command', [])] }),
            /Unknown GM command/,
        )
        compare(normal, snapshot(), new Set())
        const packets = f.call('AddChat', {
            target: { chat_type: 2 },
            type: 0,
            msg: Buffer.from('/statboost').toString('base64'),
        })
        assert(packets.some((packet) => packet.id === 10006))
        assert(packets.every((packet) => !packet.audience && !packet.recipient))
        const boosted = snapshot(),
            selected = new Set([first.guid, pet.guid])
        compare(normal, boosted, selected)
        compare(peerBefore, snapshot(f.store.load(peer.id).state), new Set())
        assert.equal(
            heroBattleLimits(boosted.find((row) => row.hero_guid === first.guid)).hp,
            heroBattleLimits(normal.find((row) => row.hero_guid === first.guid)).hp + 10000,
        )
        assert.equal(f.state().player.heros_info.battle_infos.find((row) => row.hero_id === first.guid).hp, hp)
        gm('statboost on')
        compare(normal, snapshot(), selected)
        assert.throws(
            () =>
                f.call('GMCommands', {
                    cmds: [modelCommand('statboost off', []), modelCommand('unknown-command', [])],
                }),
            /Unknown GM command/,
        )
        compare(normal, snapshot(), selected)
        const wire = packets.filter((packet) => packet.id === 10006).flatMap((packet) => decode(packet).heros)
        compare(normal, wire, selected)
        const stripped = boosted.map(withoutGmBattleBoost)
        compare(normal, stripped, new Set())
        const persisted = savedRow(f.store, f.session.id).state
        assert(!persisted.includes('2147483646'), 'The local overlay submodule must never enter player JSON')
        assert.deepEqual(f.state().pets, JSON.parse(persisted).pets)
        f.call('SwitchWorldGroup', { type: 1, group_id: 2 })
        assert.equal(activeFormationManager(f.state()).cur_group, 2)
        compare(normal, snapshot(), new Set([other.guid]))
        gm('heal')
        const otherBaseHp = heroBattleLimits(normal.find((row) => row.hero_guid === other.guid)).hp
        assert.equal(
            f.state().player.heros_info.battle_infos.find((row) => row.hero_id === other.guid).hp,
            otherBaseHp + 10000,
        )
        gm('statboost off')
        compare(normal, snapshot(), new Set())
        assert.equal(f.state().player.heros_info.battle_infos.find((row) => row.hero_id === other.guid).hp, otherBaseHp)
        gm('statboost')
        const reconnect = {}
        const entry = f.call('EnterGame', { open_id: f.name }, reconnect)
        compare(normal, snapshot(), new Set())
        const freshWire = entry.filter((packet) => packet.id === 10006).flatMap((packet) => decode(packet).heros)
        compare(normal, freshWire, new Set())
        f.call('GMCommand', modelCommand('statboost', []), reconnect)
        releaseGmBattleSession(f.tables, f.session)
        compare(normal, snapshot(), new Set([other.guid]))
        releaseGmBattleSession(f.tables, reconnect)
        compare(normal, snapshot(), new Set())
    } finally {
        releaseGmBattleSession(f.tables, f.session)
        f.store.close()
    }
})
