import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { enemyDefinition, enemyBaseHpValue } from '../src/enemy-state.js'
import { pushEnemyBattleInfo } from '../src/combat-hp-wire.js'

test('story dungeon10010 applies current0.7 base HP before10009 initialization without commission coefficients', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        id = ((3n << 56n) | 1500002n).toString(),
        state = {
            world: { map_id: 6200 },
            tasks: [],
            storyCampaign: { map_id: 6200, dungeon_id: 10010 },
            combat: { map_id: 6200, runtimeEpoch: 1, entities: {} },
        },
        definition = enemyDefinition(tables, state, id),
        raw = enemyBaseHpValue(tables, definition),
        expected = Math.floor(Math.fround(raw * Math.fround(0.7)))
    assert(expected > 0 && expected < Math.floor(raw))
    assert.equal(definition.max_hp, expected)
    state.combat.entities[id] = { ...definition, uuid: id, hp: expected }
    const packets = [],
        c = {
            tables,
            state,
            push(name, value) {
                const e = protocol.byName.get(name)
                packets.push({ name, value: protocol.decode(e.rsp, protocol.encode(e.rsp, value)) })
            },
        }
    pushEnemyBattleInfo(c, { infos: [{ uuid: id, hp: expected, sp: 0, alive_state: 0, reason: 1 }] })
    assert.equal(packets.find((p) => p.name === 'CSProtoObjBattleInfoSync').value.infos[0].hp, expected)
    const ordinary = structuredClone(state)
    delete ordinary.storyCampaign
    assert.equal(
        enemyDefinition(tables, ordinary, id).max_hp,
        Math.floor(raw),
        'a map without the admitted dungeon does not inherit its scale',
    )
})
