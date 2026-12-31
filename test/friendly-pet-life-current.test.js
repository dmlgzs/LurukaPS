import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { heroModules, petModules, heroBattleLimits, syncBattle } from '../src/battle.js'
import { currentWorldActorInfo } from '../src/current-world-player.js'
import { combatState } from '../src/combat-state.js'
import { friendlyPetLifeDue, settleFriendlyPetLife } from '../src/friendly-pet-life.js'
import { saveFriendlyPetLife } from '../src/friendly-pet-state.js'

test('unchanged living partners are validated once and a new recovery map invalidates the timer index', () => {
    const id = '144115192370823169'
    let reads = 0
    const living = { version: 1, uuid: id, hp: 20, max_hp: 100, alive_state: 0, remaining: 0, duration: 20 }
    const rows = {
        get [id]() {
            reads++
            return living
        },
    }
    const state = { world: { map_id: 100 }, combat: { map_id: 100, friendlyPets: rows } }
    const c = { state, now: 10, combatSessionId: 'clock-index' }
    assert.equal(friendlyPetLifeDue(state, c.now, c.combatSessionId), false)
    assert.equal(reads, 1)
    settleFriendlyPetLife(c)
    settleFriendlyPetLife(c)
    assert.equal(reads, 1)
    saveFriendlyPetLife(state, id, { ...living, alive_state: 1, hp: 0, remaining: 20 })
    assert.throws(() => friendlyPetLifeDue(state, c.now, c.combatSessionId), /recovery clock is malformed/)
    saveFriendlyPetLife(state, id, living)
    assert.equal(friendlyPetLifeDue(state, c.now, c.combatSessionId), false)
})

test('10009 and map snapshots agree on current pet SP before the first hurt and after a spend', (t) => {
    const f = petModelFixture('friendly-pet-sp-snapshot')
    t.after(() => f.store.close())
    f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.call('MapLoadFinish')
    const { guid } = f.owned(500001)
    const manager = activeFormationManager(f.state())
    const owner = manager.groups.find((g) => g.id === manager.cur_group).control
    f.call('WearPet', { hero_guid: owner, pet_guid: guid })
    const state = structuredClone(f.state())
    const combat = combatState(state, f.game.clock())
    combat.entities[guid] = { uuid: guid, sp: 17 }
    combat.petSp = {}
    const snapshots = () => {
        const frames = []
        syncBattle({ state, tables: f.tables, push: (name, value) => frames.push(f.game.packet(name, value)) })
        const packet = frames.find((p) => p.id === 10009)
        return [
            f.protocol.decode(f.protocol.byId.get(10009).rsp, packet.payload),
            currentWorldActorInfo(f.tables, state).battle,
        ].map((b) => b.infos.find((row) => row.uuid === guid).sp)
    }
    assert.deepEqual(snapshots(), [17, 17])
    combat.petSp[guid] = 0
    assert.deepEqual(snapshots(), [0, 0])
    combat.petSp[guid] = 19
    combat.map_id++
    assert.deepEqual(snapshots(), [0, 0])
})

test('6517 uses the initial 10006 roster for full and injured pets, preserving a spent zero across login', (t) => {
    const f = petModelFixture('pet-login-vitals')
    t.after(() => f.store.close())
    const first = f.owned(500001),
        other = f.owned(500297)
    f.store.transact(f.session.id, 0, (s) => {
        const battle = combatState(s, f.game.clock())
        battle.entities[first.guid] = { uuid: first.guid, hp: 51, sp: 40 }
        battle.petSp = { [first.guid]: 0 }
    })
    const login = f.call('EnterGame', { open_id: f.name }, {})
    const read = (id) =>
        login.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const bag = read(6517)[0].pet_infos
    assert.deepEqual(
        bag.fight_info.map((row) => row.uid),
        bag.pets.map((p) => p.guid),
    )
    const vitals = new Map(bag.fight_info.map((row) => [row.uid, row]))
    assert.equal(vitals.get(first.guid).hp, 51)
    assert.equal(vitals.get(first.guid).sp, 0)
    const actor = read(10006)
        .flatMap((row) => row.heros)
        .find((row) => row.hero_guid === other.guid)
    assert.equal(vitals.get(other.guid).hp, heroBattleLimits(actor).hp)
    assert.equal(f.state().combat.friendlyPets?.[first.guid], undefined)
})

test('ordinary pet life shares accepted hurt, pause-aware recovery and explicit revival state', () => {
    const f = petModelFixture('friendly-pet-life-current'),
        encode = f.protocol.encode
    let now = 1800000000,
        session = f.session
    f.game.clock = () => now
    const call = (name, request = {}) => f.call(name, request, session),
        state = () => f.state(),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        life = (packets, id) =>
            packets
                .filter((p) => p.id === 10009)
                .flatMap((p) => decode(p).infos)
                .find((i) => i.uuid === id),
        ack = (packets, index) =>
            packets
                .filter((p) => p.id === 10706)
                .flatMap((p) => decode(p).battle_info)
                .find((r) => r.hurt_info?.dmg_inc_id === index)?.hurt_info,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        sequences = () => f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all()
    try {
        f.store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const pet = f.owned(500001),
            manager = activeFormationManager(state()),
            heroId = manager.groups.find((g) => g.id === manager.cur_group).control
        call('WearPet', { hero_guid: heroId, pet_guid: pet.guid })
        const hero = state().player.heros_info.heros.find((h) => h.guid === heroId),
            bound = state().pets.find((p) => p.guid === pet.guid),
            maxHp = heroBattleLimits(petModules(f.tables, state(), bound, [heroModules(f.tables, state(), hero)])).hp
        let enemy
        f.store.transact(session.id, 0, (s) => {
            enemy = currentFixedGroup(f.tables, s, { minHp: 100 }).ids[0]
            // Independent accepted SP checkpoint in the prior actor layout;
            // HP remains absent so the first hurt uses the current max source.
            combatState(s, now).entities[pet.guid] = { uuid: pet.guid, sp: 17 }
        })
        const hit = (index, delta, target = pet.guid) =>
            call('BattleInfoReduce', {
                base_time: String(now * 1000 + 1),
                uint64_dic: [enemy, target],
                battle_info: [
                    { hurt_info: { from_id: '1', tar_id: '2', hp_change: delta, cur_hp: 0, dmg_inc_id: index } },
                ],
            })
        assert(maxHp > 20)
        const first = hit(1, -7)
        assert(ack(first, 1), 'Ordinary friendly pets need10706, not only a raw delta in entities')
        assert.equal(ack(first, 1).cur_hp, maxHp - 7)
        assert.equal(life(first, pet.guid).hp, maxHp - 7)
        assert.equal(life(first, pet.guid).sp, 17)
        assert(first.findIndex((p) => p.id === 10009) < first.findIndex((p) => p.id === 10706))
        assert.equal(ack(hit(1, -7), 1).cur_hp, maxHp - 7)
        const before = structuredClone(state()),
            beforeSql = sql(),
            beforeSequences = sequences()
        let intercepted = false
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(10706).rsp) {
                intercepted = true
                throw Error('friendly-pet-hurt-codec')
            }
            return encode.call(this, type, ...args)
        }
        assert.throws(() => hit(2, -maxHp), /friendly-pet-hurt-codec/)
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), beforeSql)
        assert.deepEqual(sequences(), beforeSequences)
        f.protocol.encode = encode
        const death = hit(2, -maxHp)
        assert.equal(life(death, pet.guid).alive_state, 1)
        assert.equal(ack(death, 2).cur_hp, 0)
        const beforeRead = structuredClone(state().combat.friendlyPets)
        now += 5
        call('SyncMailbox')
        assert.deepEqual(
            state().combat.friendlyPets,
            beforeRead,
            'A read-only query must not checkpoint the life clock',
        )
        call('GamePause', { operate: true, game_time: String(now * 1000) })
        now += 100
        assert(!life(f.game.tick(session.id, session), pet.guid), 'Pause does not complete recovery')
        call('GamePause', { operate: false, game_time: String(now * 1000) })
        now += 14
        assert(!life(f.game.tick(session.id, session), pet.guid))
        now++
        const recovered = life(f.game.tick(session.id, session), pet.guid)
        assert(recovered, 'The existing tick publishes the recovery completion')
        assert.equal(recovered.hp, maxHp)
        assert.equal(recovered.alive_state, 0)
        assert.equal(recovered.sp, 17, 'Recovery preserves accepted SP from the prior actor layout')
        assert(!life(f.game.tick(session.id, session), pet.guid), 'A completed recovery is not repeated')
        assert.equal(ack(hit(3, -1), 3).cur_hp, maxHp - 1, 'Recovered and hurt HP use the same source')
        hit(4, -maxHp)
        const heroHp = state().player.heros_info.battle_infos.find((h) => h.hero_id === heroId).hp
        hit(5, -heroHp, heroId)
        now += 100
        assert(!life(f.game.tick(session.id, session), pet.guid), 'A dead bound hero stops recovery')
        call('ReviveHero', { hero_uuid: heroId, revive_val: heroHp })
        now += 20
        assert.equal(life(f.game.tick(session.id, session), pet.guid).alive_state, 0)
        hit(6, -maxHp)
        now += 5
        f.game.closeFoodSession(session)
        now += 1000
        session = {}
        const login = call('EnterGame', { open_id: f.name })
        assert.equal(life(login, pet.guid).alive_state, 1, 'Offline time does not finish the LOCAL recovery')
        const stored = decode(login.find((p) => p.id === 6517)).pet_infos.fight_info.find((r) => r.uid === pet.guid)
        assert.deepEqual([stored.hp, stored.sp], [life(login, pet.guid).hp, life(login, pet.guid).sp])
        call('MapLoadFinish')
        now += 14
        assert(!life(f.game.tick(session.id, session), pet.guid))
        now++
        assert.equal(life(f.game.tick(session.id, session), pet.guid).alive_state, 0)
        hit(7, -maxHp)
        // This is the current explicit HP revival protocol, not an artificial
        // edit of the new life ledger or a manufactured recovery completion.
        call('ReviveHero', { hero_uuid: pet.guid, revive_val: 10 })
        assert.equal(ack(hit(8, -1), 8).cur_hp, 9)
        now += 30
        assert(!life(f.game.tick(session.id, session), pet.guid), 'Explicit revival cancels automatic recovery')
        hit(9, -maxHp)
        now += 5
        call('WearPet', { hero_guid: heroId, pet_guid: '0' })
        now += 100
        assert(!life(f.game.tick(session.id, session), pet.guid), 'An unbound pet does not recover on the LOCAL clock')
        call('WearPet', { hero_guid: heroId, pet_guid: pet.guid })
        now += 15
        assert.equal(life(f.game.tick(session.id, session), pet.guid).alive_state, 0)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
