import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { createPets } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import { heroModules, petModules, heroBattleLimits } from '../src/battle.js'
import { actorTotemAttributes, homeTotemAttributes } from '../src/home-totem.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { ErrorCode } from '../src/error-codes.js'
import { gridAnchor, validatePlacement } from '../src/home-grid.js'

test('current6195 charges the current tier, updates permanent hero/pet module12 and preserves stored highest-level effects', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-totem-')),
        config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        file = path.join(directory, 'case.sqlite'),
        now = 1800000000
    let store,
        game,
        session = {},
        seq = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => now })
        },
        state = () => store.load(session.id).state,
        call = (name, data = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            assert(entry, 'Current protocol is unavailable: ' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
            })
        },
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        enter = () => call('EnterGame', { open_id: 'solo-current-home-totem' }),
        module = (info) => info.modules.find((row) => row.module_type === 12).sub_modules[0].attrs.attrs,
        value = (info, id) => module(info).find((row) => row.attr_id === id)?.attr_val,
        coins = () => state().player.attr_infos.attrs.find((row) => row.attr_id === 103)?.attr_val ?? '0'
    try {
        build()
        enter()
        call('EnterHome')
        let hpGuid, petGuid
        const species = tables
            .get('pet')
            .find((row) => tables.find('template_value', row.id) && petModelEligibility(tables, row.id).eligible)
        store.transact(session.id, 0, (draft) => {
            const home = draft.home,
                locate = home.builds[0].locate,
                fire = home.nextBuildGuid++,
                stored = home.nextBuildGuid++
            hpGuid = home.nextBuildGuid++
            home.builds.push(
                {
                    guid: fire,
                    build_id: 140001,
                    build_type: 65,
                    build_level: 1,
                    status: 1,
                    locate: { ...locate, anchor: locate.anchor + 100 },
                },
                {
                    guid: hpGuid,
                    build_id: 140010,
                    build_type: 65,
                    build_level: 1,
                    status: 1,
                    locate: { ...locate, anchor: locate.anchor + 200 },
                },
            )
            ;(home.storedBuilds ??= []).push({
                guid: stored,
                build_id: 140001,
                build_type: 65,
                build_level: 3,
                status: 1,
            })
            home.inventory.push(
                { build_id: 140001, total_num: 2, used_num: 1, unlock: true },
                { build_id: 140010, total_num: 1, used_num: 1, unlock: true },
                { build_id: 140002, total_num: 5, used_num: 0, unlock: true },
            )
            petGuid = createPets(tables, draft, species.id, 1, 1001, (min, max) => (max === undefined ? 0 : min))[0]
                .guid
            grantRewards(tables, draft, [{ itemtype: 10, itemid: 103, itemnum: 50000 }])
            draft.homeRevision++
        })
        call('EnterHome')
        const id = session.id,
            initial = state(),
            hero = initial.player.heros_info.heros[0],
            pet = initial.pets.find((row) => row.guid === petGuid),
            oldHero = heroModules(tables, initial, hero),
            oldPet = petModules(tables, initial, pet, [oldHero])
        assert.equal(value(oldHero, 52), '60', 'Stored level3 replaces placed level1, not60+20')
        assert.equal(value(oldHero, 5), '800000')
        assert.equal(value(oldPet, 5), '800000')
        const slot = initial.pets.indexOf(pet)
        assert.deepEqual(petModules(tables, initial, pet, [oldHero], slot), oldPet)
        assert.equal(actorTotemAttributes(tables, initial, { ...pet, guid: 'absent' }, 'pet', slot).size, 0)
        assert.equal(actorTotemAttributes(tables, initial, { ...pet, type: 2 }, 'pet', slot).size, 0)
        assert.equal(value(oldHero, 53), undefined, 'Uninstantiated inventory is not an effect source')
        assert.equal(actorTotemAttributes(tables, initial, { ...hero, trail: true }, 'hero').size, 0)
        const trial = { ...pet, type: 2, hero_id: hero.guid },
            withoutTotem = structuredClone(oldHero)
        withoutTotem.modules = withoutTotem.modules.filter((row) => row.module_type !== 12)
        assert.deepEqual(
            petModules(tables, initial, trial, [oldHero]).modules,
            petModules(tables, initial, trial, [withoutTotem]).modules,
            'Trial pets must not inherit the hero totem either',
        )
        store.transact(id, 0, (draft) => {
            const life = draft.player.heros_info.battle_infos.find((row) => row.hero_id === hero.guid)
            life.hp = Math.min(life.hp, 100)
            life.sp = 1
        })
        const before = state(),
            publisher = game.packet
        try {
            game.packet = function (name, data, ...args) {
                if (name === 'CSProtoHeroAttrInfoSync') throw Error('injected-totem-attributes')
                return publisher.call(this, name, data, ...args)
            }
            assert.throws(() => call('HomeBuildTotemUpgrade', { guid: hpGuid }), /injected-totem-attributes/)
        } finally {
            game.packet = publisher
        }
        assert.deepEqual(state(), before)
        const packets = call('HomeBuildTotemUpgrade', { guid: hpGuid }),
            ack = packets.findIndex((packet) => packet.id === 6195),
            attributes = packets.findIndex((packet) => packet.id === protocol.byName.get('CSProtoHeroAttrInfoSync').id)
        assert(attributes >= 0 && attributes < ack)
        assert.deepEqual(decode(packets[ack]), {})
        assert.equal(coins(), '40000', 'Level1->2 costs10000 from the current row, not20000 from next')
        const current = state(),
            upgraded = current.home.builds.find((row) => row.guid === hpGuid),
            newHero = heroModules(
                tables,
                current,
                current.player.heros_info.heros.find((row) => row.guid === hero.guid),
            ),
            newPet = petModules(
                tables,
                current,
                current.pets.find((row) => row.guid === petGuid),
                [newHero],
            ),
            life = current.player.heros_info.battle_infos.find((row) => row.hero_id === hero.guid)
        assert.equal(upgraded.build_id, 140010)
        assert.equal(upgraded.build_level, 2)
        assert.equal(value(newHero, 5), '1100000')
        assert.equal(value(newPet, 5), '1100000')
        assert.equal(heroBattleLimits(newHero).hp - heroBattleLimits(oldHero).hp, 30)
        assert.equal(life.hp, before.player.heros_info.battle_infos.find((row) => row.hero_id === hero.guid).hp)
        assert.equal(life.sp, before.player.heros_info.battle_infos.find((row) => row.hero_id === hero.guid).sp)
        store.transact(id, 0, (draft) => {
            draft.home.builds.find((row) => row.guid === hpGuid).build_level = 15
            draft.homeRevision++
        })
        const maxed = state()
        assert.throws(
            () => call('HomeBuildTotemUpgrade', { guid: hpGuid }),
            (error) => error.code === ErrorCode.HomeBuildStatusLimit,
        )
        assert.deepEqual(state(), maxed)
        store.transact(id, 0, (draft) => {
            draft.home.builds.find((row) => row.guid === hpGuid).build_level = 2
            draft.homeRevision++
        })
        // One real placement verifies the new effect hook. This searches only
        // static geometry; it does not dispatch a matrix of gameplay requests.
        const placementState = state(),
            block = tables.find('home_block', 101),
            start = block.blockStartPos.split('|').map(Number),
            end = block.blockEndPos.split('|').map(Number)
        let locate
        search: for (let x = start[0]; x < end[0]; x++)
            for (let y = start[1]; y < end[1]; y++) {
                const candidate = { block_id: block.id, anchor: gridAnchor(x, y), direction: 0 }
                try {
                    validatePlacement(tables, placementState, 140002, candidate)
                    locate = candidate
                    break search
                } catch (error) {
                    if (!/overlaps|outside home block/.test(error.message)) throw error
                }
            }
        assert(locate)
        const placed = call('BuildLocate', { build_id: 140002, locate })
        assert(
            placed.some(
                (packet) =>
                    packet.id === protocol.byName.get('CSProtoHeroAttrInfoSync').id &&
                    decode(packet).heros.some((row) => row.hero_guid === hero.guid && value(row, 53) === '20'),
            ),
        )
        call('BuildUnlocate', { guid: hpGuid })
        assert.equal(homeTotemAttributes(tables, state()).get(5), 110)
        store.close()
        store = null
        session = {}
        build()
        const restored = enter()
        assert.equal(session.id, id)
        assert(
            restored.some(
                (packet) =>
                    packet.id === protocol.byName.get('CSProtoHeroAttrInfoSync').id &&
                    decode(packet).heros.some((row) => row.hero_guid === hero.guid && value(row, 5) === '1100000'),
            ),
        )
        assert.equal(coins(), '40000')
    } finally {
        store?.close()
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
        assert(path.basename(directory).startsWith('lurukaps-totem-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
