import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'

const near = (a, b) => assert(Math.abs(a - b) < 0.00002, `${a} ~= ${b}`)
test('10009 and 10706 retain pet life on a combined HP and SP hit and its retry', () => {
    const f = hitSpFixture('pet-hp-and-sp', { pets: true, storage: { layoutVersion: 5 } })
    try {
        const pet = f.petIds[0],
            enemy = f.targets[1]
        f.attributes(pet, { 105: 10000 })
        f.start()
        f.hit()
        const before = f.total(pet)
        assert(before > 3)
        const petStrike = f.call('BattleInfoReduce', {
            base_time: String(f.time()),
            uint64_dic: [pet, enemy],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 101 } }],
        })
        const hit = (index, hp) =>
            f.call('BattleInfoReduce', {
                base_time: String(f.time()),
                uint64_dic: [enemy, pet],
                battle_info: [
                    { hurt_info: { from_id: '1', tar_id: '2', hp_change: hp, dmg_inc_id: index, delta_sp: -100 } },
                ],
            })
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        const life = (packets) =>
            packets
                .filter((p) => p.id === 10009)
                .flatMap((p) => decode(p).infos)
                .find((row) => row.uuid === pet)
        const ack = (packets) =>
            packets
                .filter((p) => p.id === 10706)
                .flatMap((p) => decode(p).battle_info)
                .find((row) => row.hurt_info)?.hurt_info
        const first = hit(2, -7)
        const saved = f.state().combat.friendlyPets[pet]
        assert.equal(saved.hp, saved.max_hp - 7)
        assert.equal(ack(petStrike).from_hp, saved.max_hp)
        near(f.total(pet), before - 1)
        assert.equal(life(first).hp, saved.hp)
        assert.equal(life(first).alive_state, 0)
        assert.equal(life(first).sp, Math.floor(before - 1))
        assert.equal(ack(first).cur_hp, saved.hp)
        assert.equal(ack(first).tar_sp, Math.floor(before - 1))
        assert.equal(ack(first).delta_sp, undefined)
        const again = hit(2, -7)
        assert.equal(ack(again).cur_hp, saved.hp)
        near(f.total(pet), before - 1)
        const spOnly = hit(3, undefined)
        assert.equal(ack(spOnly).cur_hp, saved.hp)
        assert.equal(ack(spOnly).tar_sp, Math.floor(before - 2))
        assert.equal(ack(hit(3, undefined)).cur_hp, saved.hp)
        near(f.total(pet), before - 2)
        const down = hit(4, -saved.max_hp)
        assert.equal(life(down).hp, 0)
        assert.equal(life(down).alive_state, 1)
        assert.equal(ack(down).cur_hp, 0)
        near(f.total(pet), before - 3)
    } finally {
        f.close()
    }
})
test('native hit sharing gives each alive ally one nonrecursive addition and applies each pets own gain modifiers', () => {
    const f = hitSpFixture('combat-hit-sp-share-current', { pets: true, heroIds: [199001, 108001, 108002] })
    try {
        const [hero, other, third] = f.heroes,
            [mainPet, backPet, thirdPet] = f.petIds,
            snapshot = () => [...f.heroes, ...f.petIds].map(f.total)
        f.attributes(hero, { 105: 5000, 228: 2500 })
        f.attributes(other, { 105: 10000, 228: 5000 })
        f.attributes(third, { 105: 999999, 228: 999999 })
        f.attributes(mainPet, { 105: 2000, 228: 1000 })
        f.attributes(backPet, { 105: 4000, 228: 2000 })
        f.start()
        const first = f.hit()
        // Source .67*1.75. Every other hero gets50% of this delta,
        // not a share divided by party size or boosted by recipient stats.
        const gains = [1.1725, 0.58625, 0.58625, 3.37987, 4.15984, 2.5999]
        snapshot().forEach((n, i) => near(n, gains[i]))
        assert.equal(
            f.state().combat.hitSpRecovery.actors[other],
            undefined,
            'isAddition does not own another interval gate',
        )
        f.call('BattleInfoReduce', first.request)
        snapshot().forEach((n, i) => near(n, gains[i]))
        f.start(other, 10800101)
        f.hit()
        snapshot().forEach(
            (n, i) => near(n, gains[i]),
            'another actor starting does not reset the original actor interval',
        )
        f.store.transact(f.account, 0, (state) => {
            state.player.heros_info.battle_infos.find((h) => h.hero_id === hero).sp = 100
            state.combat.energyRemainders[hero] = 0
        })
        f.start()
        f.hit()
        near(f.total(hero), 100)
        for (const id of [other, third, mainPet, backPet, thirdPet])
            near(f.total(id), gains[[...f.heroes, ...f.petIds].indexOf(id)] * 2)
        // A dead background hero is absent from GetAliveHeros; neither it
        // nor its attached pet receives an addition. A dead main pet is also skipped.
        f.hit({ owner: f.targets[1], target: third, cfg: 42, skill: 3000001, param: '42', loss: -999999 })
        f.hit({ owner: f.targets[1], target: mainPet, cfg: 42, skill: 3000001, param: '42', loss: -999999 })
        const afterDeaths = snapshot()
        f.start()
        const before = structuredClone(f.state()),
            pending = structuredClone([...f.store.pending]),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10009).rsp) throw Error('shared-sp-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.hit(), /shared-sp-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual([...f.store.pending], pending)
        } finally {
            f.protocol.encode = encode
        }
        f.hit()
        near(f.total(hero), 100)
        near(f.total(other), afterDeaths[1] + gains[1])
        near(f.total(third), afterDeaths[2])
        near(f.total(mainPet), afterDeaths[3])
        near(f.total(backPet), afterDeaths[4] + gains[4])
        near(f.total(thirdPet), afterDeaths[5])
        // A pet-owned damage source restores that pet; it is not promoted to
        // its associated hero and must not fan out to the whole formation.
        const beforePet = snapshot()
        f.hit({ owner: backPet, param: '0', cfg: 199001011 })
        // A valid wire uint64 with no provenance skips extra SP, preserving HP.
        assert.deepEqual(snapshot(), beforePet)
        f.hit({ owner: backPet, param: '9999999999999999', cfg: 199001011 })
        near(f.total(backPet), beforePet[4] + 1.072)
        for (const id of [...f.heroes, mainPet, thirdPet])
            near(f.total(id), beforePet[[...f.heroes, ...f.petIds].indexOf(id)])
    } finally {
        f.close()
    }
})
