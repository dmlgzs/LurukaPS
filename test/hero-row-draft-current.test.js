import test from 'node:test'
import assert from 'node:assert/strict'
import { syncBattle } from '../src/battle.js'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { isCanonicalPetGuid, parsePetGuid, permanentPetGuid } from '../src/pet-guid.js'
import { freezeData } from '../src/plain-data.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { queryDraft } from '../src/query-draft.js'
import { editHero, editHeroes, heroView } from '../src/roster-draft.js'
import { Store } from '../src/store.js'

const roster = () => ({
    player: {
        basic_info: { id: 1 },
        heros_info: {
            heros: ['11', '12', '13'].map((guid) => ({ guid, lv: 1, oguid: [0, 0] })),
            battle_infos: [{ hero_id: '11', hp: 5 }],
        },
    },
})

test('a request that edits one hero shares every other row', () => {
    const base = freezeData(roster()),
        rows = base.player.heros_info.heros,
        draft = queryDraft(base, true, true),
        { state } = draft
    assert.equal(heroView(state), rows)
    assert.equal(state.player.heros_info.battle_infos[0].hp, 5)
    assert.equal(heroView(state), rows, 'another field of the branch leaves the list alone')
    assert.equal(draft.unchanged(), true)

    editHero(state, '12').oguid[0] = 7
    assert.equal(editHero(state, '12'), editHero(state, '12'))
    assert.equal(editHero(state, '99'), undefined)
    assert.equal(draft.unchanged(), false)
    assert.deepEqual(rows[1].oguid, [0, 0], 'the published row stays')
    const seen = heroView(state)
    assert.deepEqual(
        seen.map((hero, slot) => hero === rows[slot]),
        [true, false, true],
    )
    const saved = draft.projection().player.heros_info.heros
    assert.deepEqual(
        saved.map((hero, slot) => hero === rows[slot]),
        [true, false, true],
    )
    assert.deepEqual(saved[1].oguid, [7, 0])

    // Code that reads the list itself may write to any row of it.
    const edited = editHero(state, '12'),
        open = state.player.heros_info.heros
    assert.equal(open[1], edited)
    open[2].lv = 9
    editHeroes(
        state,
        (hero) => hero.lv === 1,
        (hero) => (hero.lv = 2),
    )
    assert.deepEqual(
        heroView(state).map((hero) => hero.lv),
        [2, 2, 9],
    )
    assert.deepEqual(
        rows.map((hero) => hero.lv),
        [1, 1, 1],
    )
    // Replacing the list is seen as well, and plain states work alike.
    state.player.heros_info.heros = [{ guid: '12', lv: 4 }]
    assert.equal(editHero(state, '12').lv, 4)
    const plain = roster()
    editHero(plain, '13').lv = 3
    assert.equal(heroView(plain)[2].lv, 3)
})

test('identities keep their parts and their checks when they are remembered', () => {
    const guid = permanentPetGuid(7, 3)
    for (let again = 0; again < 2; again++) {
        assert.deepEqual({ ...parsePetGuid(guid) }, { guid, type: 2, index: 3, ownerId: 7 })
        assert.deepEqual({ ...parsePetGuid('007') }, { guid: '7', type: 0, index: 0, ownerId: 7 })
        assert.equal(parsePetGuid(7).guid, '7')
        assert.equal(isCanonicalPetGuid(guid, 7), true)
        assert.equal(isCanonicalPetGuid(guid, 8), false)
        for (const bad of ['', '-1', '1.5', 'x', '18446744073709551616', 2 ** 60, null, undefined])
            assert.throws(() => parsePetGuid(bad), /Invalid pet identity/)
    }
    assert(Object.isFrozen(parsePetGuid(guid)))
})

test('an equipment list the request has opened gives the attributes of what is in it now', async (t) => {
    const config = configuration(),
        protocol = new Protocol(config.base),
        tables = new Tables(config.tables),
        now = 1797359061,
        store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, { clock: () => now }),
        session = { token: '0'.repeat(48) }
    t.after(() => store.close())
    for (const [index, name] of ['Login', 'EnterGame'].entries()) {
        const entry = protocol.byName.get('CSProto' + name),
            payload = protocol.encode(entry.req, { open_id: 'opened' })
        await game.dispatch(session, { id: entry.id, seq: index + 1, payload })
    }
    const base = structuredClone(store.load(session.id).state),
        hero = base.player.heros_info.heros[0]
    hero.oguid = [9001]
    base.ornaments = [
        {
            guid: 9001,
            id: tables.get('accessory')[0].id,
            lv: 0,
            wear_hero: hero.guid,
            infos: [{ key: 2001, val: 5 }],
        },
    ]
    freezeData(base)
    const sent = (state, shared) => {
        const packets = [],
            push = (name, value) =>
                packets.push([name, protocol.encode(protocol.byName.get(name).rsp, value).toString('hex')])
        syncBattle({ tables, state, now, push, pushBefore: push, protocol: shared ? protocol : undefined })
        return packets
    }
    const plain = (change) => {
        const state = structuredClone(base)
        change?.(state)
        return sent(state, false)
    }
    assert.deepEqual(sent(queryDraft(base, true, true).state, true), plain(), 'calculated and kept')
    const { state } = queryDraft(base, true, true)
    assert(!Object.isFrozen(state.ornaments[0]) && !Object.isFrozen(state.player.soulessence_infos))
    assert.deepEqual(sent(state, true), plain(), 'an equal copy')
    const change = (target) => (target.ornaments[0].infos[0].val = 900)
    change(state)
    assert.deepEqual(sent(state, true), plain(change), 'the same copy after an edit')
    assert.notDeepEqual(plain(change), plain())

    // The roster is sent without being copied into the request.
    const draft = queryDraft(base, true, true),
        encode = (player) => game.packet('CSProtoSyncPlayerData', { heros_info: player.heros_info }).payload
    assert.deepEqual(encode(draft.state.player), encode(structuredClone(base).player))
    assert.equal(heroView(draft.state), base.player.heros_info.heros)
})
