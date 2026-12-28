import test from 'node:test'
import assert from 'node:assert/strict'
import { currentRunes } from '../src/hero-equipment.js'
import { maximumLevel } from '../src/handlers/progression.js'
import { heroSkillUpgrade } from '../src/hero-skill-upgrades.js'
import { adminPanelFixture } from './helpers/admin-panel-fixture.js'

async function upgrade(f, id, kind, keys, options = {}) {
    const { version } = await f.list(id, kind)
    const preview = await f.request(`players/${id}/asset-preview`, {
        version,
        operation: { kind, action: 'full', keys, options },
    })
    return { preview: preview.data, ...(await f.commit(id, preview)) }
}
const give = async (f, id, command) => {
    const online = f.server.admin.gm.online(id)
    const { status, data } = await f.request('execute', {
        playerId: id,
        expectedOnline: online,
        requestId: crypto.randomUUID(),
        command,
        args: [],
    })
    assert.equal(status, 200, JSON.stringify(data))
}
function complete(tables, hero) {
    assert.deepEqual(
        hero.rune_ids,
        currentRunes(tables, hero).map((rune) => rune.id),
    )
    for (const [slot, skill] of tables.find('hero', hero.conf_id).skillSystem.split('|').entries())
        if (Number(skill)) assert.throws(() => heroSkillUpgrade(tables, hero, slot), String(hero.conf_id))
}

test('every hero and pet reaches the limits of the player level and stays valid at login', async (t) => {
    const f = await adminPanelFixture(t),
        { game, store } = f.server,
        { tables } = game,
        name = 'admin-full-offline',
        id = f.create(name, (state) => {
            state.player.basic_info.lv = 60
        }),
        cap = (table) => maximumLevel(tables.get(table), 60)
    const first = await f.join(name)
    await give(f, id, 'giveallheroes')
    await give(f, id, 'giveallpets')
    await first.close()
    while (f.server.admin.gm.online(id)) await new Promise((resolve) => setTimeout(resolve, 20))
    const before = structuredClone(f.state(id))
    const heroes = await upgrade(f, id, 'heroes', 'all'),
        pets = await upgrade(f, id, 'pets', 'all', { favor: true })
    assert.equal(heroes.status, 200, JSON.stringify(heroes.data))
    assert.equal(pets.status, 200, JSON.stringify(pets.data))
    const after = f.state(id)
    for (const hero of after.player.heros_info.heros.filter((row) => !row.trail && row.type !== 2)) {
        const old = before.player.heros_info.heros.find((row) => row.guid === hero.guid)
        assert.equal(hero.hero_lv, cap('hero_level'))
        assert.equal(hero.favorability_lv, old.favorability_lv)
        assert.equal(hero.hero_grade, old.hero_grade)
        const ranks = tables
            .get('talent_rank')
            .filter((row) => row.heroId === hero.conf_id && row.rankLevelLimit <= hero.hero_lv)
        assert.equal(hero.hero_rank, Math.max(...ranks.map((row) => row.rank)))
        complete(tables, hero)
    }
    const favor = Math.max(...tables.get('pet_favorability').map((row) => row.level))
    for (const pet of after.pets.filter((row) => row.type !== 2)) {
        const old = before.pets.find((row) => row.guid === pet.guid)
        assert.equal(pet.lv, cap('pet_level'))
        assert.equal(pet.favor_lv, favor)
        assert.deepEqual(pet.gene_infos, old.gene_infos)
        assert.deepEqual(pet.talent_id, old.talent_id)
    }
    // Nothing is paid for or handed out.
    assert.deepEqual(after.player.sbag_infos, before.player.sbag_infos)
    assert.equal(after.player.basic_info.gold, before.player.basic_info.gold)

    const again = await upgrade(f, id, 'heroes', 'all')
    assert.equal(again.status, 409)
    assert.equal(again.data.error ?? again.data.message, '所选都已经养满')
    store.flushPending()
    const client = await f.join(name)
    await client.barrier()
    const synced = f.received(client, 'CSProtoSyncPlayerData').flatMap((row) => row.heros_info?.heros ?? [])
    assert(synced.every((hero) => hero.trail || hero.hero_lv === cap('hero_level')))
})

test('chosen heroes and pets are upgraded online, busy or finished ones are reported and left alone', async (t) => {
    const f = await adminPanelFixture(t),
        name = 'admin-full-online',
        id = f.create(name, (state) => {
            state.player.basic_info.lv = 60
        }),
        cap = (table) => maximumLevel(f.server.game.tables.get(table), 60)
    const client = await f.join(name),
        state = () => f.state(id)
    await give(f, id, 'giveallheroes')
    await give(f, id, 'giveallpets')
    const [first, second] = state().player.heros_info.heros.filter((row) => !row.trail && row.type !== 2)
    const one = await upgrade(f, id, 'heroes', [first.guid], { favor: true, grade: true })
    assert.equal(one.status, 200, JSON.stringify(one.data))
    assert.equal(one.data.sync, 'enqueued')
    const hero = (guid) => state().player.heros_info.heros.find((row) => row.guid === guid)
    assert.equal(hero(first.guid).hero_lv, cap('hero_level'))
    assert(hero(first.guid).hero_grade > 0)
    assert(hero(first.guid).favorability_lv > 1)
    complete(f.server.game.tables, hero(first.guid))
    assert.equal(hero(second.guid).hero_lv, second.hero_lv)

    const both = await upgrade(f, id, 'heroes', [first.guid, second.guid], { favor: true, grade: true })
    assert.equal(both.status, 200, JSON.stringify(both.data))
    assert.match(both.preview.warnings[0], /^已经养满（1 个）/)

    const [busy, free] = state().pets
    f.server.store.transact(id, 0, (saved) => {
        saved.pets.find((row) => row.guid === busy.guid).station_lock = true
    })
    const pets = await upgrade(f, id, 'pets', [busy.guid, free.guid])
    assert.equal(pets.status, 200, JSON.stringify(pets.data))
    assert.match(pets.preview.warnings[0], /工作/)
    assert.equal(state().pets.find((row) => row.guid === free.guid).lv, cap('pet_level'))
    assert.equal(state().pets.find((row) => row.guid === busy.guid).lv, busy.lv)
    await client.barrier()
    const sent = f.received(client, 'CSProtoSyncPlayerData').flatMap((row) => row.heros_info?.heros ?? [])
    assert.equal(sent.findLast((row) => row.guid === second.guid).hero_lv, cap('hero_level'))

    for (const keys of [[], ['1', '1'], 'every'])
        assert.equal((await upgrade(f, id, 'heroes', keys)).status, 400, JSON.stringify(keys))
    assert.equal((await upgrade(f, id, 'souls', 'all')).status, 400)
})
