import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { numericGeneAttributes } from '../src/pet-gene-numeric.js'
import { petSoulRow, petSoulAttributes, planPetSoulUpgrade } from '../src/pet-star-soul.js'
import { petData } from '../src/pets.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'
import { combatState } from '../src/combat-state.js'
import { syncLinkPower } from '../src/currency.js'
import { preparePetHandbook } from '../src/pet-handbook.js'
import { heroBattleLimits, petModules } from '../src/battle.js'

const packed = (group, node) => ((BigInt(group) << 32n) | BigInt(node)).toString()
const amount = (state, type, id) =>
    type === 10 && id === 2
        ? state.player.basic_info.gold
        : state.player.sbag_infos.items
              .filter((item) => item.itemid === id)
              .reduce((total, item) => total + item.itemnum, 0)
test('star-soul and numeric gene attributes reuse validated rows without sharing pet values', () => {
    const base = new Tables(configuration().tables)
    const tables = Object.create(base)
    let reads = 0
    const info = new Proxy(base.get('battle_info'), {
        get(target, key) {
            if (typeof key === 'string' && /^\d+$/.test(key)) reads++
            return Reflect.get(target, key)
        },
    })
    tables.get = (key) => (key === 'battle_info' ? info : base.get(key))
    const pet = {
        config_id: 500001,
        soul_link_level: packed(3, 1),
        lv: 60,
        gene_infos: [{ gene_id: 533079, pos: 1, gene_lv: 1 }],
    }
    const first = petSoulAttributes(tables, pet)
    assert.equal(first.get(2005), 3200)
    first.clear()
    const gene = numericGeneAttributes(tables, pet)
    assert.equal(gene.get(1001), 300)
    gene.set(1001, 0)
    assert(reads > 0)
    reads = 0
    assert.equal(petSoulAttributes(tables, pet).get(2005), 3200)
    assert.equal(numericGeneAttributes(tables, pet).get(1001), 300)
    assert.equal(reads, 0)
    const row = petSoulRow(tables, pet).row
    row.attrSumParam = '2005#3200|2005#1'
    assert.throws(() => petSoulAttributes(tables, pet), { code: ErrorCode.PetSoulLinkConfig })
    tables.find('skillsub_attrup', 533079).attributeList = '99999999#2'
    assert.throws(() => numericGeneAttributes(tables, pet), { code: ErrorCode.GeneConfIsNull })
})

function fixture(name) {
    const account = 'pet-star-soul-current-' + name,
        f = achievementFixture(account)
    // A fresh 1.0 account no longer owns the entire pet collection.
    f.store.transact(f.session.id, 0, (state) =>
        grantRewards(f.tables, state, [{ itemtype: 5, itemid: 500001, itemnum: 1 }]),
    )
    const guid = f.state().pets.find((pet) => pet.config_id === 500001)?.guid
    assert(guid)
    const edit = (fn) => f.store.transact(f.session.id, 0, fn)
    edit((state) => {
        state.tasks = []
        state.taskRecords = f.tables.get('task').map((row) => ({ task_id: row.id, count: 1, time: 1799999900 }))
        const pet = state.pets.find((pet) => pet.guid === guid)
        pet.lv = 1
        pet.suppress_lv = 0
        const config = f.tables.find('pet', pet.config_id),
            costs = new Map()
        for (const row of f.tables
            .get('pet_starsoul')
            .filter((row) => row.templateId === config.starsoulId && row.type !== 3)) {
            for (const reward of [
                ...parseRewards(row.item),
                ...(row.kiboItemNum ? [{ itemtype: 3, itemid: config.starsoulItem, itemnum: row.kiboItemNum }] : []),
            ]) {
                const key = reward.itemtype + ':' + reward.itemid
                costs.set(key, { ...reward, itemnum: (costs.get(key)?.itemnum ?? 0) + reward.itemnum })
            }
        }
        grantRewards(f.tables, state, [...costs.values()])
    })
    const pet = () => f.state().pets.find((pet) => pet.guid === guid)
    const login = () => {
        const entry = f.protocol.byName.get('CSProtoEnterGame')
        return f.game.dispatch(
            {},
            { id: entry.id, seq: 1, payload: f.protocol.encode(entry.req, { open_id: account, reconnect: true }) },
        )
    }
    return {
        ...f,
        guid,
        edit,
        pet,
        login,
        snapshot: () => f.store.load(f.session.id),
        up: () => f.call('KiboStarLinkSoulUpdate', { u64: guid }),
    }
}
test('11912 updates only the trained pet and preserves its recorded energy and health', (t) => {
    const f = fixture('target-only')
    t.after(() => f.store.close())
    f.edit((s) => {
        grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 7 }])
        // Resolve acquisition bonuses before measuring the separate upgrade.
        preparePetHandbook(f.tables, s)
        const battle = combatState(s, 1800000000)
        const pet = s.pets.find((p) => p.guid === f.guid)
        const max_hp = heroBattleLimits(petModules(f.tables, s, pet, [])).hp
        battle.friendlyPets = {
            [pet.guid]: { version: 1, uuid: pet.guid, hp: 111, max_hp, alive_state: 0, remaining: 0, duration: 30 },
        }
        battle.petSp = { [pet.guid]: 39 }
    })
    const before = f.state().combat.friendlyPets[f.guid]
    const packets = f.up()
    assert.equal(publishedPet(f, packets).soul_link_level, packed(1, 2))
    const rows = (id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const profiles = rows(6517).flatMap((r) => r.pet_infos.pets)
    const actors = rows(10006).flatMap((r) => r.heros)
    const vitals = rows(10009).flatMap((r) => r.infos)
    t.diagnostic(
        '11912 profile and attribute bytes ' +
            packets
                .filter((p) => p.id === 6517 || p.id === 10006)
                .map((p) => p.payload.length)
                .join(', '),
    )
    assert.deepEqual(
        profiles.map((p) => p.guid),
        [f.guid],
    )
    assert.equal(rows(6547).length, 0)
    assert.deepEqual(
        actors.map((a) => a.hero_guid),
        [f.guid],
    )
    assert.equal(heroBattleLimits(actors[0]).hp, before.max_hp + 800)
    assert.equal(f.state().combat.friendlyPets[f.guid].max_hp, before.max_hp + 800)
    assert.deepEqual(
        vitals.map((p) => [p.uuid, p.hp, p.sp]),
        [[f.guid, 111, 39]],
    )
})

function publishedPet(f, packets) {
    const index = packets.findIndex((packet) => packet.id === 6517),
        ack = packets.findIndex((packet) => packet.id === 11912)
    assert(index >= 0 && index < ack, 'petAction refreshStarSoul success callback reads the already synchronized pet')
    assert(
        packets.some((packet, i) => packet.id === 10006 && i < ack),
        'Derived combat attributes precede the UI callback',
    )
    return f.protocol
        .decode(f.protocol.byId.get(6517).rsp, packets[index].payload)
        .pet_infos.pets.find((pet) => pet.guid === f.guid)
}

test('current11912 uses the displayed node pet-level gate, including0, and publishes packed star-soul before its success callback', () => {
    const f = fixture('opening')
    try {
        f.edit((state) => {
            state.player.basic_info.lv = 1
        })
        for (const next of [
            [1, 2],
            [2, 1],
        ]) {
            const before = f.state(),
                row = petSoulRow(f.tables, f.pet()).row
            assert.equal(row.unlocklevel, 0)
            const costs = parseRewards(row.item),
                packets = f.up(),
                wire = publishedPet(f, packets)
            assert.equal(wire.soul_link_level, packed(...next))
            // Same unpacking as current petAction.lua: floor(high32), low32.
            assert.deepEqual(
                [Number(BigInt(wire.soul_link_level) >> 32n), Number(BigInt(wire.soul_link_level) & 0xffffffffn)],
                next,
            )
            for (const cost of costs)
                assert.equal(
                    amount(before, cost.itemtype, cost.itemid) - amount(f.state(), cost.itemtype, cost.itemid),
                    cost.itemnum,
                )
        }
        assert.equal(f.pet().lv, 1)
        assert.equal(petSoulRow(f.tables, f.pet()).row.unlocklevel, 50)
        const saved = f.snapshot()
        assert.throws(f.up, (error) => error.code === ErrorCode.PetSoulLevelCondition)
        assert.deepEqual(f.snapshot(), saved)
        const login = f.login(),
            synced = f.protocol.decode(
                f.protocol.byId.get(6517).rsp,
                login.find((packet) => packet.id === 6517).payload,
            )
        assert.equal(synced.pet_infos.pets.find((pet) => pet.guid === f.guid).soul_link_level, packed(2, 1))
    } finally {
        f.store.close()
    }
})

test('all current templates use pet-level thresholds while player LV cannot bypass them, and saved unlocked nodes are never downgraded', () => {
    const f = fixture('boundaries')
    try {
        const state = f.state(),
            rows = f.tables.get('pet_starsoul')
        assert.equal(rows.length, 126)
        assert(rows.every((row) => !Object.hasOwn(row, 'unlockCondition')))
        assert.deepEqual(
            [...new Set(rows.map((row) => row.unlocklevel))].sort((a, b) => a - b),
            [0, 50, 60, 70, 80],
        )
        for (const template of new Set(rows.map((row) => row.templateId))) {
            const config = f.tables.get('pet').find((row) => row.starsoulId === template)
            assert(config)
            const pet = petData(f.tables, config.id, f.guid, 2001)
            pet.suppress_lv = 0
            for (const row of rows.filter((row) => row.templateId === template && row.type !== 3)) {
                pet.soul_link_level = packed(row.group, row.node)
                pet.lv = Math.max(1, row.unlocklevel)
                state.player.basic_info.lv = 1
                assert(planPetSoulUpgrade(f.tables, state, pet).value)
                if (row.unlocklevel > 0) {
                    pet.lv = row.unlocklevel - 1
                    state.player.basic_info.lv = 99
                    const oldLevel = pet.soul_link_level,
                        oldAttrs = petSoulAttributes(f.tables, pet)
                    assert.throws(
                        () => planPetSoulUpgrade(f.tables, state, pet),
                        (error) => error.code === ErrorCode.PetSoulLevelCondition,
                    )
                    assert.equal(pet.soul_link_level, oldLevel)
                    assert.deepEqual(petSoulAttributes(f.tables, pet), oldAttrs)
                }
            }
        }
    } finally {
        f.store.close()
    }
})

test('real high-level upgrades retain current costs, cumulative progress and terminal rejection across11912 and reconnect', () => {
    const f = fixture('full')
    try {
        f.edit((state) => {
            state.player.basic_info.lv = 1
            state.pets.find((pet) => pet.guid === f.guid).lv = 80
        })
        const rows = petSoulRow(f.tables, f.pet()).rows
        for (let index = 0; index < rows.length - 1; index++) {
            const before = f.state(),
                plan = planPetSoulUpgrade(f.tables, before, f.pet()),
                packets = f.up()
            assert.equal(publishedPet(f, packets).soul_link_level, plan.value)
            for (const cost of plan.costs)
                assert.equal(amount(before, cost.type, cost.id) - amount(f.state(), cost.type, cost.id), cost.num)
        }
        const max = f.pet().soul_link_level,
            progress = structuredClone(f.state().petStarSoulProgress)
        assert.equal(petSoulRow(f.tables, f.pet()).row.type, 3)
        const before = f.snapshot()
        assert.throws(f.up, (error) => error.code === ErrorCode.PetSoulMaxLevel)
        assert.deepEqual(f.snapshot(), before)
        f.edit((state) => {
            state.pets.find((pet) => pet.guid === f.guid).lv = 1
        })
        f.login()
        assert.equal(f.pet().soul_link_level, max)
        assert.deepEqual(
            f.state().petStarSoulProgress,
            progress,
            'Re-login and a lower pet LV do not revoke already earned facts',
        )
    } finally {
        f.store.close()
    }
})

test('current material shortage and6517 encoding failures roll back currencies, soul nodes, skills and accumulated facts', () => {
    const f = fixture('rollback'),
        encode = f.protocol.encode.bind(f.protocol)
    try {
        f.edit((state) => {
            const pet = state.pets.find((pet) => pet.guid === f.guid)
            state.player.basic_info.lv = 50
            syncLinkPower(f.tables, state)
            pet.lv = 50
            pet.soul_link_level = packed(2, 2)
            state.player.sbag_infos.items = []
        })
        const before = f.snapshot()
        assert.throws(f.up, (error) => error.code === ErrorCode.ItemNotEnough)
        assert.deepEqual(f.snapshot(), before)
        const row = petSoulRow(f.tables, f.pet()).row
        f.edit((state) =>
            grantRewards(
                f.tables,
                state,
                parseRewards(row.item).filter((reward) => reward.itemtype === 3),
            ),
        )
        const prepared = f.snapshot(),
            rsp = f.protocol.byId.get(6517).rsp
        f.protocol.encode = (name, value) => {
            if (name === rsp) throw Error('soul pet sync codec')
            return encode(name, value)
        }
        assert.throws(f.up, /soul pet sync codec/)
        assert.deepEqual(f.snapshot(), prepared)
        f.protocol.encode = encode
        publishedPet(f, f.up())
        assert.equal(f.pet().soul_link_level, packed(2, 3))
        const malformed = structuredClone(f.pet())
        malformed.lv = NaN
        assert.throws(
            () => planPetSoulUpgrade(f.tables, f.state(), malformed),
            (error) => error.code === ErrorCode.GameConfig,
        )
        const badTables = Object.create(f.tables),
            currentId = petSoulRow(f.tables, f.pet()).row.id
        badTables.get = (name) =>
            name === 'pet_starsoul'
                ? f.tables.get(name).map((row) => (row.id === currentId ? { ...row, unlocklevel: -1 } : row))
                : f.tables.get(name)
        assert.throws(
            () => planPetSoulUpgrade(badTables, f.state(), f.pet()),
            (error) => error.code === ErrorCode.PetSoulLinkConfig,
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
