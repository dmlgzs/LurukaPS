import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setup } from './social-wheel-fixture.js'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { petData, petGrade } from '../src/pets.js'
import { orderPetBoxes } from '../src/pet-box-order.js'
import policy from '../configs/pet-box-order-policy.json' with { type: 'json' }
import { ErrorCode } from '../src/error-codes.js'
function seed(f) {
    f.store.transact(f.session.id, 0, (s) => {
        s.pets = [500024, 500045, 500001, 500007].map((id, i) => ({
            ...petData(f.tables, id, String(1000 + i), [106, 103, 204, 201][i]),
            lv: [7, 2, 4, 1][i],
            grade: [30, 10, 20, 20][i],
        }))
        s.lockedPetBoxes = []
    })
}
const positions = (s) => Object.fromEntries(s.pets.map((p) => [p.guid, p.box_id]))
function request(f, rule, extra = {}) {
    return f.call('OrderPetBoxInfo', { box: 1, is_all: false, is_seq_order: true, order_id: rule, ...extra })
}
test('6542 one move projects one final 6517 row and skips both box names and battle rebuild', (t) => {
    const f = petModelFixture('sort-box-changed-only')
    t.after(() => f.store.close())
    f.call('GMCommand', modelCommand('give', [5, 500001, 6]))
    const moved = f.state().pets[2].guid
    f.call('SetPetBoxInfo', { guid: moved, box_id: 209 })
    const packet = f.game.packet
    const builds = []
    f.game.packet = function (name, data, ...args) {
        if (name === 'CSProtoPetInfoSync') builds.push(data.pet_infos.pets.map((p) => p.guid))
        if (name === 'CSProtoHeroAttrInfoSync' || name === 'CSProtoPetBoxInfoSync') builds.push(name)
        return packet.call(this, name, data, ...args)
    }
    const out = f.call('OrderPetBoxInfo', { box: 2, order_id: [5], is_seq_order: true })
    assert.deepEqual(builds, [[moved]])
    assert.deepEqual(
        out.filter((p) => [6517, 6547, 10006, 10009, 6542].includes(p.id)).map((p) => p.id),
        [6517, 6542],
    )
    const rows = f.protocol.decode(f.protocol.byId.get(6517).rsp, out.find((p) => p.id === 6517).payload).pet_infos.pets
    assert.deepEqual(
        rows.map((row) => [row.guid, row.box_id]),
        [[moved, 201]],
    )
})

test('6542 current talent tier accepts five priorities, follows 6517 and preserves ties until a secondary key is chosen', (t) => {
    const f = petModelFixture('pet-box-talent-current')
    t.after(() => f.store.close())
    f.call('GMCommand', modelCommand('give', [5, 500001, 4]))
    const ids = f.state().pets.map((p) => p.guid)
    f.store.transact(f.session.id, 0, (s) => {
        for (const [i, p] of s.pets.entries()) {
            for (const dim of p.comprehension) dim.level = [7, 5, 2, 5][i]
            p.lv = [1, 9, 2, 3][i]
        }
        // Six levels of 5 give total 0. One ordinary dimension at 6
        // gives 1. Both are displayed as tier 3, unlike the other pets.
        s.pets[1].comprehension.find((d) => ![7, 1].includes(d.attr_id)).level = 6
    })
    const sort = (order_id, is_seq_order = true) => f.call('OrderPetBoxInfo', { box: 1, order_id, is_seq_order })
    const sorted = () =>
        f
            .state()
            .pets.toSorted((a, b) => a.box_id - b.box_id)
            .map((p) => ids.indexOf(p.guid))
    const first = sort([5])
    assert.deepEqual(sorted(), [2, 1, 3, 0])
    const sync = first.find((p) => p.id === 6517)
    assert.ok(sync && first.indexOf(sync) < first.findIndex((p) => p.id === 6542))
    const rows = f.protocol.decode(f.protocol.byId.get(6517).rsp, sync.payload).pet_infos.pets
    for (const row of rows) assert.equal(row.talent_grade, [6, 3, 1, 3][ids.indexOf(row.guid)])
    sort([5, 2, 1, 3, 4])
    assert.deepEqual(sorted(), [2, 3, 1, 0])
    sort([5, 2], false)
    assert.deepEqual(sorted(), [0, 1, 3, 2])
    const revision = f.state().petRevision
    assert.ok(!sort([5, 2], false).some((p) => p.id === 6517))
    assert.equal(f.state().petRevision, revision)
    f.call('EnterGame', { open_id: f.name }, {})
    assert.deepEqual(sorted(), [0, 1, 3, 2])
})

test('6542 current-box sorting physically updates positions by wire grade then level without moving other boxes;6517 precedes ACK', () => {
    const f = setup()
    try {
        seed(f)
        const before = f.state()
        const out = request(f, [1, 2])
        assert.deepEqual(positions(f.state()), { 1000: 102, 1001: 101, 1002: 204, 1003: 201 })
        assert(out.findIndex((p) => p.id === 6517) < out.findIndex((p) => p.id === 6542))
        for (const p of f.state().pets) {
            const old = before.pets.find((o) => o.guid === p.guid)
            assert.deepEqual({ ...p, box_id: old.box_id }, old)
        }
        assert.deepEqual(f.state().player, before.player)
        assert.deepEqual(f.state().home, before.home)
    } finally {
        f.close()
    }
})
test('6542 all-scope acceptsbox0 and all4ordered priorities from actual currentpet table; reverse and configurable direction are real', () => {
    const f = setup()
    try {
        seed(f)
        for (const rule of [1, 2, 3, 4]) {
            const before = f.state(),
                value = (p) =>
                    rule === 1
                        ? p.grade
                        : rule === 2
                          ? p.lv
                          : rule === 3
                            ? Number(String(f.tables.find('pet', p.config_id).element).split('|')[0])
                            : f.tables.find('pet', p.config_id).petStage
            const expected = [...before.pets].sort((a, b) => value(a) - value(b) || a.box_id - b.box_id)
            request(f, [rule], { box: 0, is_all: true })
            assert.deepEqual(
                [...f.state().pets].sort((a, b) => a.box_id - b.box_id).map((p) => p.guid),
                expected.map((p) => p.guid),
            )
        }
        request(f, [2], { box: 0, is_all: true, is_seq_order: false })
        assert.deepEqual(
            [...f.state().pets].sort((a, b) => a.box_id - b.box_id).map((p) => p.lv),
            [7, 4, 2, 1],
        )
        policy.sequentialDirection = 'descending'
        request(f, [2], { box: 0, is_all: true, is_seq_order: true })
        assert.deepEqual(
            [...f.state().pets].sort((a, b) => a.box_id - b.box_id).map((p) => p.lv),
            [7, 4, 2, 1],
        )
    } finally {
        policy.sequentialDirection = 'ascending'
        f.close()
    }
})
test('6542 ties retain original physical order and repeated sorting does not increment pet revision', () => {
    const f = setup()
    try {
        seed(f)
        request(f, [1], { is_all: true, box: 0 })
        let s = f.state(),
            tied = s.pets.filter((p) => p.grade === 20).sort((a, b) => a.box_id - b.box_id)
        assert.deepEqual(
            tied.map((p) => p.guid),
            ['1003', '1002'],
        )
        request(f, [1], { is_all: true, box: 0 })
        assert.deepEqual(f.state().pets, s.pets)
        assert.equal(f.state().petRevision, s.petRevision)
    } finally {
        f.close()
    }
})
test('6542 locked box is protected in single/globalscope; pet lock alone permits relocation, invalid priority/box does not mutate', () => {
    const f = setup()
    try {
        seed(f)
        f.store.transact(f.session.id, 0, (s) => (s.lockedPetBoxes = [1]))
        let before = f.state()
        assert.throws(
            () => request(f, [1]),
            (e) => e.code === ErrorCode.PetBoxAlreadlyLock,
        )
        assert.deepEqual(f.state(), before)
        request(f, [2], { is_all: true, box: 0 })
        assert.deepEqual(
            f.state().pets.filter((p) => p.box_id < 200),
            before.pets.filter((p) => p.box_id < 200),
        )
        assert(f.state().pets.every((p) => p.is_lock))
        for (const data of [
            { box: 0, order_id: [1] },
            { box: 999, order_id: [1] },
            { box: 2, order_id: [] },
            { box: 2, order_id: [1, 1] },
            { box: 2, order_id: [6] },
            { box: 2, order_id: [5, 5] },
        ]) {
            before = f.state()
            assert.throws(
                () => f.call('OrderPetBoxInfo', data),
                (e) => [ErrorCode.PetBoxNotExist, ErrorCode.InvalidArgument].includes(e.code),
            )
            assert.deepEqual(f.state(), before)
        }
    } finally {
        f.close()
    }
})
test('6542 protects retained unavailable positions but does not hide arbitrary missing configs', (t) => {
    const f = petModelFixture('pet-box-retired-position')
    t.after(() => f.store.close())
    const pets = [
        { guid: '1', config_id: 500001, box_id: 104, lv: 3 },
        { guid: '2', config_id: 500189, box_id: 102, lv: 2 },
        { guid: '3', config_id: 500002, box_id: 103, lv: 1 },
        { guid: '4', config_id: 500190, box_id: 0, lv: 2 },
        { guid: ((31n << 56n) | 1n).toString(), config_id: 500001, box_id: 0, lv: 1 },
    ]
    const context = { state: { pets }, tables: f.tables }
    const req = { box: 1, is_seq_order: true, order_id: [2] }
    orderPetBoxes(context, req)
    assert.deepEqual(
        pets.map((row) => row.box_id),
        [103, 102, 101, 0, 0],
    )
    assert.deepEqual([...context.petBoxMove.guids], ['3', '1'])
    pets[1].guid = pets[0].guid
    assert.throws(() => orderPetBoxes(context, req), { code: ErrorCode.GameConfig })
    pets[1].guid = '2'
    pets[1].config_id = 99999999
    assert.throws(() => orderPetBoxes(context, req), { code: ErrorCode.PetConfNotExist })
    assert.deepEqual(
        pets.map((row) => row.box_id),
        [103, 102, 101, 0, 0],
    )
})

test('6542 carriedbox0 and trialactors are never packed into persistent slots or alter formations', () => {
    const f = setup()
    try {
        seed(f)
        const state = f.state(),
            base = structuredClone(state.pets[0])
        state.pets.push({
            ...base,
            guid: '144115188075855999',
            box_id: 0,
            hero_id: state.player.heros_info.heros[0].guid,
        })
        state.pets.push({ ...base, guid: ((9n << 56n) | 1n).toString(), box_id: 0 })
        const actors = structuredClone(state.pets.slice(-2)),
            groups = structuredClone(state.player.group_mgrs)
        orderPetBoxes({ tables: f.tables, state }, { box: 0, is_all: true, is_seq_order: true, order_id: [2] })
        assert.deepEqual(state.pets.slice(-2), actors)
        assert.deepEqual(state.player.group_mgrs, groups)
        assert.equal(state.pets.filter((p) => p.box_id > 0).length, 4)
    } finally {
        f.close()
    }
})
test('6542 scoring uses existing fallback only for old missinggrade; invalid overlap and codec failures roll back', () => {
    const f = setup(),
        encode = f.protocol.encode
    try {
        seed(f)
        const state = f.state()
        delete state.pets[0].grade
        const expected = petGrade(f.tables, state.pets[0])
        assert(Number.isFinite(expected))
        orderPetBoxes({ tables: f.tables, state }, { box: 1, is_seq_order: true, order_id: [1] })
        assert.equal(state.pets[0].grade, undefined)
        const bad = f.state()
        bad.pets[1].box_id = bad.pets[0].box_id
        assert.throws(
            () => orderPetBoxes({ tables: f.tables, state: bad }, { box: 1, is_seq_order: true, order_id: [1] }),
            (e) => e.code === ErrorCode.GameConfig,
        )
        for (const id of [6517, 6542]) {
            const before = f.state(),
                type = f.protocol.byId.get(id).rsp
            f.protocol.encode = function (name, ...args) {
                if (name === type) throw Error('box-sort codec')
                return encode.call(this, name, ...args)
            }
            assert.throws(() => request(f, [1]), /box-sort codec/)
            assert.deepEqual(f.state(), before)
            f.protocol.encode = encode
        }
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
test('6542 SQLite reopen retains physical layout, pet identities and inventory without grants', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-order-')),
        file = path.join(dir, 's.sqlite')
    let f = setup(file)
    try {
        seed(f)
        request(f, [2, 3, 4, 1], { is_all: true, box: 0 })
        const before = f.state()
        f.close()
        f = setup(file)
        assert.deepEqual(positions(f.state()), positions(before))
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(
            f.state().pets.map((p) => p.guid),
            before.pets.map((p) => p.guid),
        )
    } finally {
        f.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
