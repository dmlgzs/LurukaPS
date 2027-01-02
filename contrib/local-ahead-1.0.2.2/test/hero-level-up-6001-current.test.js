import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { maximumLevel } from '../src/handlers/progression.js'

// Current CSLvUpHero (CSCore.proto): uint64 hero_id + repeated SimpleItem items;
// the response is Rewards. 6001 must be a real handler, not an empty success:
// it checks ownership, level cap and materials, then writes level/exp and
// publishes the recomputed hero attributes.

const c = configuration(),
    protocol = new Protocol(c.base),
    tables = new Tables(c.tables)

function setup() {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        session = {}
    let seq = 1
    const call = (name, r) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, pushSeq: 0, payload: protocol.encode(e.req, r) })
    }
    call('EnterGame', { open_id: 'hero-level-6001' })
    for (const command of ['gold 100', 'item 400000 3'])
        call('GMCommand', { command: Buffer.from(command).toString('base64') })
    return { store, session, call }
}

const stateOf = (store, session) => store.load(session.id).state
const heroOf = (state) => state.player.heros_info.heros[0]
const itemCount = (state, id) =>
    state.player.sbag_infos.items.find((row) => row.itemid === id)?.itemnum ?? 0
const decode = (packets, name) => {
    const entry = protocol.byName.get(name)
    return packets.filter((p) => p.id === entry.id).map((p) => protocol.decode(entry.rsp, p.payload))
}
const flatAttrs = (actor) =>
    actor.modules
        .flatMap((module) => module.sub_modules)
        .flatMap((sub) => sub.attrs?.attrs ?? [])
        .map((attr) => `${attr.attr_id}:${attr.attr_val}`)

test('6001 is registered and a real upgrade updates level, materials, gold and attributes', () => {
    const { store, session, call } = setup()
    try {
        const entry = protocol.byName.get('CSProtoLvUpHero')
        assert.equal(entry.id, 6001)
        assert.equal(entry.req, 'cs.CSLvUpHero')
        assert.equal(entry.rsp, 'cs.Rewards')

        const before = stateOf(store, session),
            hero = heroOf(before),
            itemsBefore = itemCount(before, 400000),
            goldBefore = before.player.basic_info.gold
        const packets = call('LvUpHero', { hero_id: hero.guid, items: [{ item_id: 400000, item_num: 1 }] })
        const after = stateOf(store, session),
            grown = heroOf(after)

        assert(grown.hero_lv > hero.hero_lv)
        assert.equal(itemCount(after, 400000), itemsBefore - 1)
        // hero_level exp 100 x HERO_LEVELUP_GOLD 2000 / 10000 = 20 gold.
        assert.equal(after.player.basic_info.gold, goldBefore - 20)

        // Rewards reply on 6001 itself: empty reward list (the upgrade is pushed separately).
        const replies = decode(packets, 'CSProtoLvUpHero')
        assert.equal(replies.length, 1)
        assert.deepEqual(replies[0].rewards ?? [], [])

        // Rebuilt attributes for the upgraded hero, not a stale snapshot.
        const actors = decode(packets, 'CSProtoHeroAttrInfoSync').flatMap((row) => row.heros)
        const actor = actors.find((row) => row.hero_guid === hero.guid)
        assert(actor, 'attribute sync must contain the upgraded hero')
        assert(flatAttrs(actor).length > 0)

        // Player snapshot carries the persisted level.
        const syncs = decode(packets, 'CSProtoSyncPlayerData')
        assert(
            syncs.some((row) =>
                (row.heros_info?.heros ?? []).some((h) => h.guid === hero.guid && h.hero_lv === grown.hero_lv),
            ),
        )

        // A second upgrade recomputes attributes again (level-dependent template).
        const more = call('LvUpHero', { hero_id: hero.guid, items: [{ item_id: 400000, item_num: 1 }] })
        const second = decode(more, 'CSProtoHeroAttrInfoSync')
            .flatMap((row) => row.heros)
            .find((row) => row.hero_guid === hero.guid)
        assert.notDeepEqual(flatAttrs(second), flatAttrs(actor))
    } finally {
        store.close()
    }
})

test('6001 rejects unowned, capped and underfunded requests atomically', () => {
    const { store, session, call } = setup()
    try {
        const start = stateOf(store, session),
            hero = heroOf(start)

        assert.throws(() => call('LvUpHero', { hero_id: '999999999', items: [{ item_id: 400000, item_num: 1 }] }),
            /Hero not owned/)
        assert.deepEqual(stateOf(store, session), start)

        // Only 3 exp items are owned.
        assert.throws(() => call('LvUpHero', { hero_id: hero.guid, items: [{ item_id: 400000, item_num: 99 }] }))
        assert.deepEqual(stateOf(store, session), start)

        assert.throws(() => call('LvUpHero', { hero_id: hero.guid, items: [] }), /Invalid item selection/)
        assert.deepEqual(stateOf(store, session), start)

        const cap = maximumLevel(tables.get('hero_level'), start.player.basic_info.lv)
        store.transact(session.id, 0, (draft) => {
            heroOf(draft).hero_lv = cap
        })
        const capped = stateOf(store, session)
        assert.throws(() => call('LvUpHero', { hero_id: hero.guid, items: [{ item_id: 400000, item_num: 1 }] }),
            /Already at level cap/)
        assert.deepEqual(stateOf(store, session), capped)
    } finally {
        store.close()
    }
})

test('6001 repeated requests apply once each and a later failure rolls back', () => {
    const { store, session, call } = setup()
    try {
        const hero = heroOf(stateOf(store, session))
        const request = { hero_id: hero.guid, items: [{ item_id: 400000, item_num: 1 }] }
        call('LvUpHero', request)
        const first = stateOf(store, session)
        call('LvUpHero', request)
        const twice = stateOf(store, session)

        assert(heroOf(twice).hero_lv > heroOf(first).hero_lv)
        assert.equal(itemCount(twice, 400000), 1)
        assert.equal(twice.player.basic_info.gold, 60)

        // Third request needs 2 items but only 1 remains: no partial write.
        assert.throws(() => call('LvUpHero', { hero_id: hero.guid, items: [{ item_id: 400000, item_num: 2 }] }))
        assert.deepEqual(stateOf(store, session), twice)
    } finally {
        store.close()
    }
})
