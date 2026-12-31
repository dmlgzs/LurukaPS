import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { indexRoster } from '../src/roster-index.js'
import { petData } from '../src/pets.js'
import { syncDungeonEntryBattle } from '../src/battle.js'
import { currentMapMember, currentMapPet } from '../src/current-map-member.js'
import { preparePetHandbook } from '../src/pet-handbook.js'

test('selected party reads bounded indexed rows and produces the same map, attribute, life and cooldown packets', () => {
    const tables = new Tables(configuration().tables),
        state = seedPlayer(tables, 1, 'entry-scan')
    const hero = state.player.heros_info.heros[0],
        manager = state.player.group_mgrs.find((m) => m.type === 1),
        team = manager.groups.find((g) => g.id === manager.cur_group)
    const guid = (index) => ((2n << 56n) | (BigInt(index) << 32n) | 1n).toString()
    const active = petData(tables, 500001, guid(2000), 101, undefined, () => 0)
    active.hero_id = hero.guid
    hero.pet_id = active.guid
    team.heros = [{ hero_id: hero.guid, pet_id: active.guid }]
    team.control = hero.guid
    const rows = Array.from({ length: 2000 }, (_, i) =>
        i === 1999 ? active : { guid: guid(i + 1), hero_id: '0', config_id: 500001 },
    )
    let reads = 0
    state.pets = new Proxy(Object.freeze(rows), {
        get(target, key) {
            if (typeof key === 'string' && /^\d+$/.test(key)) reads++
            return target[key]
        },
    })

    preparePetHandbook(tables, state, { force: true })
    const publish = () => {
        const map = currentMapMember(state, 1)
        const frames = []
        syncDungeonEntryBattle({ id: 1, tables, state, push: (name, data) => frames.push({ name, data }) }, () => {})
        return { map, frames }
    }
    const baseline = publish()
    assert.deepEqual(
        baseline.frames.find((p) => p.name === 'CSProtoHeroAttrInfoSync').data.heros.map((x) => x.hero_guid),
        [hero.guid, active.guid],
    )
    indexRoster({ value: state.pets, rows: new Map(rows.map((value, ordinal) => [value.guid, { value, ordinal }])) })

    reads = 0
    const indexed = publish()
    assert(reads < 15, 'current party projection should not visit all boxed actors')
    assert.deepEqual(indexed, baseline)
    state.trialGroup = { pets: [{ ...active, type: 2 }] }
    assert.throws(() => currentMapPet(state, team.heros[0]), { code: ErrorCode.GameConfig })
    delete state.trialGroup
    state.pets = [active, { ...active }]
    assert.throws(() => currentMapPet(state, team.heros[0]), { code: ErrorCode.GameConfig })
})
