import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { mutationFixture, mutationTestGuid, mutationTemporaryDatabase } from './pet-mutation-fixture.js'

function checkSync(f, packets, expected) {
    const trace = packets.filter((p) => [6539, 6544, 6517, 6547, 10006, 10009, 10800].includes(p.id))
    assert.deepEqual(
        trace.map((p) => p.id),
        expected,
    )
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const { pets } = decode(trace.find((p) => p.id === 6517)).pet_infos
    assert.deepEqual(
        pets.map((p) => p.guid),
        [mutationTestGuid],
    )
    const { mutation_times, mutation_info, gene_infos } = f.target()
    assert.equal(pets[0].mutation_times, mutation_times)
    assert.deepEqual(pets[0].mutation_info, mutation_info)
    // Current 6517 encodes fixed-level DNA at zero. Combat and storage use level one.
    assert(gene_infos.every((gene) => gene.gene_lv === 1))
    assert.deepEqual(
        pets[0].gene_infos,
        gene_infos.map((gene) => ({ ...gene, gene_lv: 0 })),
    )
    const attributes = trace.filter((p) => p.id === 10006).map((p) => decode(p).heros)
    for (const actors of attributes)
        assert.deepEqual(
            actors.map((a) => a.hero_guid),
            [mutationTestGuid],
        )
    if (attributes.length === 2) {
        const first = attributes[0][0].modules
        assert.deepEqual(
            first.map((m) => m.module_type),
            [5],
        )
        assert.deepEqual(
            first[0],
            attributes[1][0].modules.find((m) => m.module_type === 5),
        )
    }
}

test('real6539 appends one gene, debits one controlled old credit, raises gene_state only on append and replays exact request once', () => {
    const f = mutationFixture('mutation-append', { genes: 2 })
    try {
        const old = f.target()
        f.setRolls([0, 0])
        const out = f.generate(),
            frame = f.lastFrame,
            after = f.state(),
            pet = f.target()
        assert.equal(pet.gene_infos.length, 3)
        assert.equal(pet.mutation_times, old.mutation_times - 1)
        assert.equal(pet.gene_state, 2)
        assert.equal(pet.gene_infos[2].gene_lv, 1)
        assert.equal(pet.mutation_info.pos, 0)
        assert.equal(after.petMutation.pets[mutationTestGuid].pending, null)
        assert.equal(out.find((p) => p.id === 6539).payload.length, 0)
        checkSync(f, out, [6517, 10006, 6539])
        assert(out.findIndex((p) => p.id === 6517) < out.findIndex((p) => p.id === 6539))
        const wire = f.protocol
            .decode('SCPetInfoSync', out.find((p) => p.id === 6517).payload)
            .pet_infos.pets.find((p) => p.guid === mutationTestGuid)
        // The private ledger still carries two occupied pairs. Current
        // public profiles show the configured eight open slots.
        assert.equal(wire.gene_state, 8)
        assert.equal(wire.gene_infos.length, 3)
        assert.equal(JSON.stringify(wire).includes('baseHash'), false)
        const drawCount = f.draws.length
        assert.deepEqual(f.replay(frame), f.lastEncoded)
        assert.deepEqual(f.state(), after)
        assert.equal(f.draws.length, drawCount)
        f.generate()
        assert.equal(f.target().gene_infos.length, 4)
        assert.equal(f.target().mutation_times, old.mutation_times - 2)
    } finally {
        f.close()
    }
})
test('real full6539 stores all effect/innate proposal before6544 and keep does not refund or change original genome', () => {
    const f = mutationFixture('mutation-proposal', { genes: 8 })
    try {
        const old = structuredClone(f.target())
        f.setRolls([0])
        checkSync(f, f.generate(), [6517, 6539])
        const pending = f.state().petMutation.pets[mutationTestGuid].pending
        assert.equal(pending.pos, 1)
        assert.equal(pending.candidate.gene_id, f.tables.find('pet_dna', old.gene_infos[0].gene_id).evoDnaId)
        assert.deepEqual(f.target().gene_infos, old.gene_infos)
        assert.equal(f.target().gene_state, old.gene_state)
        assert.equal(f.target().mutation_times, old.mutation_times - 1)
        const before = f.state()
        assert.throws(
            () => f.generate(),
            (e) => e.code === ErrorCode.InvalidLogic,
        )
        assert.deepEqual(f.state(), before)
        checkSync(f, f.choose(false), [6517, 6544])
        assert.deepEqual(f.target().gene_infos, old.gene_infos)
        assert.equal(f.target().mutation_times, old.mutation_times - 1)
        assert.equal(f.target().mutation_info.pos, 0)
        assert.equal(f.state().petMutation.pets[mutationTestGuid].resolutions[pending.generation].kind, 'retained')
    } finally {
        f.close()
    }
})
test('real6544 accepts the durable fixed candidate without a second draw or debit and preserves unrelated current appearance', () => {
    const f = mutationFixture('mutation-accept', { genes: 8 })
    try {
        f.setRolls([0])
        checkSync(f, f.generate(), [6517, 6539])
        const pending = structuredClone(f.state().petMutation.pets[mutationTestGuid].pending),
            draws = f.draws.length
        f.edit((s) => {
            // This species has star palettes, but no alternate specialParm unit model.
            s.pets.find((p) => p.guid === mutationTestGuid).colorful = 1001
        })
        checkSync(f, f.choose(true), [10006, 10006, 6517, 6544])
        assert.deepEqual(f.target().gene_infos[0], pending.candidate)
        assert.equal(f.target().mutation_times, pending.counterAfter)
        assert.equal(f.target().colorful, 1001)
        assert.equal(f.draws.length, draws)
        const after = f.state()
        assert.throws(
            () => f.choose(true),
            (e) => e.code === ErrorCode.PetCanNotMutation,
        )
        assert.deepEqual(f.state(), after)
        const record = after.petMutation.pets[mutationTestGuid].resolutions[pending.generation]
        assert.equal(record.kind, 'accepted')
        assert.equal(record.projection.status, 'unverified-client-transition-release-gate')
    } finally {
        f.close()
    }
})
test('pending proposal persists through actual SQLite close/reopen and confirms its original candidate', () => {
    const db = mutationTemporaryDatabase()
    let f
    try {
        f = mutationFixture('mutation-reopen', { genes: 8, file: db.file })
        f.setRolls([0])
        f.generate()
        const candidate = structuredClone(f.state().petMutation.pets[mutationTestGuid].pending.candidate)
        f.close()
        f = mutationFixture('mutation-reopen', { initialize: false, file: db.file })
        f.choose(true)
        assert.deepEqual(f.target().gene_infos[candidate.pos - 1], candidate)
        assert.equal(f.draws.length, 0)
    } finally {
        if (f) f.close()
        db.cleanup()
    }
})
