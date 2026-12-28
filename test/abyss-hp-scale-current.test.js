import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { pushEnemyBattleInfo } from '../src/combat-hp-wire.js'

test('abyss34760 uses float32 scaled base HP10641 instead of scaling a truncated base to10638', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        id = ((3n << 56n) | 1500006n).toString(),
        state = {
            world: { map_id: 6805 },
            tasks: [],
            abyssRun: { map_id: 6805, dungeon_id: 34760 },
            combat: { map_id: 6805, runtimeEpoch: 1, entities: {} },
        },
        definition = enemyDefinition(tables, state, id)
    assert.equal(definition.max_hp, 10641)
    state.combat.entities[id] = { ...definition, uuid: id, hp: definition.max_hp }
    const packets = [],
        c = {
            tables,
            state,
            push(name, value) {
                const e = protocol.byName.get(name)
                packets.push({ name, value: protocol.decode(e.rsp, protocol.encode(e.rsp, value)) })
            },
        }
    pushEnemyBattleInfo(c, { infos: [{ uuid: id, hp: definition.max_hp, sp: 0, alive_state: 0, reason: 1 }] })
    assert.equal(packets.find((p) => p.name === 'CSProtoObjBattleInfoSync').value.infos[0].hp, 10641)
})
