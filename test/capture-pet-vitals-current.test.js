import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'

test('6517 import keeps confirmed pet HP and SP through UID remap without carrying combat history', (t) => {
    const f = petModelFixture('vitals-source')
    t.after(() => f.store.close())
    const { protocol, tables, game } = f
    const pet = f.owned(500001),
        other = f.owned(500297)
    const frames = f.call('EnterGame', { open_id: f.name }, {})
    const index = frames.findIndex((row) => row.id === 6517)
    const data = protocol.decode(protocol.byId.get(6517).rsp, frames[index].payload)
    data.pet_infos.fight_info = [
        { uid: pet.guid, hp: 53, sp: 17, skills: [{ skill_id: 1, cd: 23000 }] },
        { uid: other.guid, hp: 0, sp: 40 },
        { uid: '1441151880758558721', hp: 40, sp: 20 },
    ]
    frames[index] = game.packet(6517, data)
    const lines = officialCapture(protocol, frames).join('\n').replaceAll('"fightInfos":', '"fightInfoes":')
    const capture = readCapture(protocol, lines)
    const openId = 'vitals-copy'
    const { uid, state, skipped } = captureState({ tables, game, capture, openId, now: 1800000000 })
    assert.ok(skipped.some((line) => line.includes('倒地恢复')))
    assert.deepEqual(Object.keys(state.capturedPetVitals), [pet.guid])
    assert.equal(state.capturedPetVitals[pet.guid].sp, 17)
    assert.equal(state.combat?.heroCooldowns, undefined)
    let account
    f.store.login(openId, (id) => {
        account = id
        return copyPlayerState(protocol, state, uid, id)
    })
    const before = structuredClone(f.store.load(account).state.capturedPetVitals)
    const encode = protocol.encode
    try {
        protocol.encode = function (type, ...args) {
            if (type === this.byId.get(6517).rsp) throw Error('initial-pet-vitals-encode')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.call('EnterGame', { open_id: openId }, {}), /initial-pet-vitals-encode/)
        assert.deepEqual(f.store.load(account).state.capturedPetVitals, before)
    } finally {
        protocol.encode = encode
    }
    const peer = {}
    const login = f.call('EnterGame', { open_id: openId }, peer)
    const bag = protocol.decode(protocol.byId.get(6517).rsp, login.find((p) => p.id === 6517).payload).pet_infos
    const id = bag.pets.find((p) => p.config_id === pet.config_id).guid
    assert.notEqual(id, pet.guid)
    const info = bag.fight_info.find((p) => p.uid === id)
    assert.deepEqual([info.hp, info.sp, info.skills], [53, 17, []])
    assert.equal(bag.fight_info.length, 2)
    const saved = f.store.load(peer.id).state
    assert.equal(saved.combat.friendlyPets[id].hp, 53)
    assert.equal(saved.combat.petSp[id], 17)
    assert.equal(saved.capturedPetVitals, undefined)
    assert.equal(saved.combat.heroCooldowns, undefined)
    f.store.transact(account, 0, (s) => {
        s.combat.friendlyPets[id].hp = 24
        s.combat.petSp[id] = 0
    })
    const again = f.call('EnterGame', { open_id: openId, reconnect: true }, {})
    const next = protocol
        .decode(protocol.byId.get(6517).rsp, again.find((p) => p.id === 6517).payload)
        .pet_infos.fight_info.find((row) => row.uid === id)
    assert.deepEqual([next.hp, next.sp], [24, 0])
})
