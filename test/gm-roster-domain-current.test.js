import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { gmRosterCatalogue, gmHeroRewards, gmPetRewards } from '../src/gm-roster-catalogue.js'
import { ErrorCode } from '../src/error-codes.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { AdminGM } from '../src/admin-gm.js'

test('independent GM roster plans isolate unrelated broken references while full and selected-domain validation remain strict', () => {
    const current = new Tables(configuration().tables),
        expected = gmRosterCatalogue(current),
        state = seedPlayer(current, 77, 'gm-domain-source'),
        before = structuredClone(state),
        hero = 107002,
        pet = 500001,
        badHero = new Tables(current.dir)
    // Controlled reference damage using current rows, never a disk-table edit.
    // The character is not owned or needed for the requested pet operation.
    assert(expected.heroes.includes(hero) && expected.pets.includes(pet))
    badHero.cache.set(
        'hero',
        current.get('hero').map((r) => (r.id === hero ? { ...r, propertyId: 0 } : r)),
    )
    const pets = gmPetRewards(badHero, state)
    assert.deepEqual(
        pets.map((r) => r.itemid),
        expected.pets,
    )
    assert.deepEqual(state, before)
    assert.throws(
        () => gmHeroRewards(badHero, state),
        (e) => e.code === ErrorCode.GameConfig,
    )
    assert.throws(
        () => gmRosterCatalogue(badHero),
        (e) => e.code === ErrorCode.GameConfig,
    )
    assert.deepEqual(gmPetRewards(badHero, state), pets, 'a rejected hero domain does not poison the valid pet cache')
    // Exercise the actual command dispatcher as well as the planner: it must
    // not perform a full catalogue query before choosing the requested domain.
    const protocol = new Protocol(configuration().base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, badHero, { clock: () => 1800000000, rng: () => 0 }),
        session = {}
    let seq = 1
    const call = (name, data = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
            })
        },
        command = (name) => ({ command: Buffer.from(name).toString('base64') })
    try {
        call('EnterGame', { open_id: 'gm-domain-public' })
        call('MultiCampaignPlayerLoaded')
        call('GMCommand', command('giveallpets'))
        assert.deepEqual(
            store
                .load(session.id)
                .state.pets.map((p) => p.config_id)
                .sort((a, b) => a - b),
            expected.pets,
        )
        const prior = store.load(session.id).state,
            sql = store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
        assert.throws(
            () => call('GMCommand', command('giveallheroes')),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(store.load(session.id).state, prior)
        assert.deepEqual(store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id), sql)
        const admin = new AdminGM({
            game,
            store,
            protocol,
            runtime: {},
            connection: () => null,
            deliver() {},
            gmEnabled: true,
        })
        assert(admin.resources(3, '', 1).total > 0, 'item listing does not need unusable hero statistics')
        assert.equal(admin.resources(5, '', 1).total, expected.pets.length)
        assert.throws(
            () => admin.resources(1, '', 1),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.throws(
            () => admin.resources(0, '', 1),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.equal(admin.resources(5, '', 1).total, expected.pets.length)
        assert.deepEqual(store.load(session.id).state, prior)
    } finally {
        store.close()
    }
    const badPet = new Tables(current.dir)
    badPet.cache.set(
        'template_value',
        current.get('template_value').map((r) => (r.id === pet ? { ...r, baseAttribute: {} } : r)),
    )
    const heroes = gmHeroRewards(badPet, state)
    assert.deepEqual(heroes, gmHeroRewards(current, state))
    assert.deepEqual(state, before)
    assert.throws(
        () => gmPetRewards(badPet, state),
        (e) => e.code === ErrorCode.GameConfig,
    )
    assert.throws(
        () => gmRosterCatalogue(badPet),
        (e) => e.code === ErrorCode.GameConfig,
    )
    assert.deepEqual(gmHeroRewards(badPet, state), heroes)
    assert.deepEqual(state, before)
    assert(Object.isFrozen(gmRosterCatalogue(current)))
    assert(Object.isFrozen(gmRosterCatalogue(current).heroes))
    assert(Object.isFrozen(gmRosterCatalogue(current).pets))
})
