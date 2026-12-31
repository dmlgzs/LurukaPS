import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { registerPetMutations } from '../src/handlers/pet-mutation.js'
import { isolatedSettings } from '../src/mutation-test-server.js'
import { startServer } from '../src/server.js'
import { createPets } from '../src/pets.js'
import { prepareMutationTestGenes } from './pet-mutation-fixture.js'
import path from 'node:path'

test('isolated mutation server registers 6539 and 6544 with paid source and commits a single choice', async () => {
    const cfg = configuration()
    const isolated = isolatedSettings({
        ...cfg,
        database: path.join(cfg.base, 'data', 'normal.sqlite'),
        host: '0.0.0.0',
    })
    assert.equal(isolated.database, path.join(cfg.base, 'data', 'mutation-test', 'azur.sqlite'))
    assert.equal(isolated.host, '127.0.0.1')
    assert.equal(isolated.adminHost, '127.0.0.1')
    assert.throws(() => isolatedSettings({ ...cfg, database: isolated.database }), /must differ/)
    const server = await startServer({
        ...cfg,
        mutationTest: true,
        database: ':memory:',
        warmUp: false,
        adminEnabled: false,
        gamePort: 0,
        httpPort: 0,
        diagnosticsForTests: false,
    })
    const { game, protocol, store } = server,
        session = {}
    try {
        assert.equal(typeof game.mutationSourceRuntime?.complete, 'function')
        assert(game.handlers.has(6539) && game.handlers.has(6544))
        game.rng = () => 0
        let seq = 1
        const call = (name, req) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, req) })
        }
        call('EnterGame', { open_id: 'isolated-mutation-registration' })
        const guid = store.transact(session.id, 0, (state) => {
            const [pet] = createPets(game.tables, state, 500001, 1, 1001, () => 0)
            prepareMutationTestGenes(game.tables, pet, 8, 2)
            return pet.guid
        })
        const state = () => store.load(session.id).state
        const read = () => state().pets.find((p) => p.guid === guid)
        const original = read().gene_infos
        const proposal = call('UseMutationTimes', { pet_guid: guid })
        assert(proposal.some((p) => p.id === 6517) && proposal.at(-1).id === 6539)
        const pending = state().petMutation.pets[guid].pending
        assert.equal(read().mutation_times, 1)
        assert.deepEqual(read().gene_infos, original)
        const result = call('ChoseMutation', { pet_guid: guid, is_accept: true })
        const trace = result.map((p) => p.id).filter((id) => [10006, 6517, 6544].includes(id))
        assert.deepEqual(trace, [10006, 10006, 6517, 6544])
        assert.deepEqual(read().gene_infos[pending.pos - 1], pending.candidate)
        assert.equal(read().mutation_times, 1)
        assert.equal(state().petMutation.pets[guid].pending, null)
    } finally {
        await server.close()
    }
})

test('default Game registers both mutation handlers and paid source, explicit opt-out disables all three', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    try {
        const game = new Game(protocol, store, tables)
        assert.equal(game.handlers.has(6539), true)
        assert.equal(game.handlers.has(6544), true)
        assert.equal(typeof game.mutationSourceRuntime?.complete, 'function')
        const disabled = new Game(protocol, store, tables, { mutationEnabled: false })
        assert.equal(disabled.handlers.has(6539), false)
        assert.equal(disabled.handlers.has(6544), false)
        assert.equal(disabled.mutationSourceRuntime, undefined)
        let registrations = 0
        assert.equal(
            registerPetMutations(() => registrations++, tables),
            false,
        )
        assert.equal(registrations, 0)
    } finally {
        store.close()
    }
})
