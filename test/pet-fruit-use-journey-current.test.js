import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { petGeneProjection } from '../src/pet-gene-projection.js'
import { grantRewards } from '../src/rewards.js'
import { journeyModel } from '../src/journey.js'
import {
    petFruitUseFacts,
    petFruitUseRule,
    petFruitUseValue,
    recordSuccessfulPetFruitUse,
} from '../src/pet-fruit-use-progress.js'
import { ErrorCode } from '../src/error-codes.js'
import { ReplayWindow } from '../src/replay.js'
import { encodeFrame } from '../src/wire.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { permanentPetGuid } from '../src/pet-guid.js'

test('current6523 and6533 successful fruit use commits four one-success journey goals with actual item rarity and rollback', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-fruit-use-')),
        file = path.join(dir, 'test.sqlite'),
        f = petModelFixture('pet-fruit-use-journey-current', file),
        { tables, protocol } = f,
        goals = [4060401, 4060404, 4060405, 4060304],
        rows = tables.get('pet_feed_item').filter((r) => r.type === 3),
        model = journeyModel(tables)
    let closed = false,
        coldStore
    const petGuid = f.owned(500001).guid,
        pet = () => f.state().pets.find((p) => p.guid === petGuid),
        select = (rarity) =>
            rows.find(
                (r) =>
                    tables.find('common_item', r.id).rarity === rarity &&
                    !pet().gene_infos.some((g) => g.gene_id === r.dnaParam) &&
                    petGeneProjection(tables, r.dnaParam).mode === 'numeric',
            ),
        fruits = [select(2), select(3), select(4)],
        request = (item) => ({ pet_id: petGuid, item_id: item.id, slot_pos: pet().gene_infos.length === 8 ? 2 : 0 }),
        stock = (id) =>
            f
                .state()
                .player.sbag_infos.items.filter((r) => r.itemid === id)
                .reduce((n, r) => n + r.itemnum, 0),
        before = () => ({
            loaded: f.store.load(f.session.id),
            sql: f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        }),
        decodeJourney = (packets) => {
            const packet = packets.find((p) => p.id === 11880)
            assert(packet, 'same committed response must publish current journey11880')
            return protocol.decode(protocol.byId.get(11880).rsp, packet.payload)
        },
        complete = (id) => f.state().journey.targets[id].complete,
        send = (item) => f.call('UseGeneFruitReq', request(item))
    try {
        assert(goals.every((id) => model.byTarget.get(id).supported))
        assert(fruits.every(Boolean))
        assert(!petFruitUseRule(tables, [16016, 3, 2]))
        assert(!petFruitUseRule(tables, [2503, 320, 0, 2]))
        assert.equal(f.game.handlers.has(6539), false)
        assert.equal(f.game.handlers.has(6544), false)
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(
                tables,
                state,
                [...fruits.map((r) => r.id), 1750014, 1700001].map((itemid) => ({ itemtype: 3, itemid, itemnum: 3 })),
            ),
        )
        assert.equal(f.state().petFruitUseProgress, undefined, 'GM/material acquisition is not use history')
        assert(
            goals.every((id) => !complete(id)),
            'held genes and funded inventory do not backfill use',
        )
        const gated = before()
        assert.throws(
            () => send(tables.find('pet_feed_item', 1750014)),
            (e) => e.code === ErrorCode.FunctionClosed,
        )
        assert.deepEqual(before(), gated, 'native-element fruit remains gated without spending or history')
        f.store.transact(f.session.id, 0, () => {}, { defer: true, fork: (base) => ({ ...base }) })
        const pending = f.store.pending.get(f.session.id),
            borrowed = structuredClone(pending.state),
            initial = before(),
            encode = protocol.encode.bind(protocol)
        let hit = 0
        protocol.encode = (name, value) => {
            if (name === protocol.byId.get(11880).rsp && ++hit === 1) throw Error('pet-fruit-use journey11880 codec')
            return encode(name, value)
        }
        try {
            assert.throws(() => send(fruits[0]), /pet-fruit-use journey11880 codec/)
        } finally {
            protocol.encode = encode
        }
        assert.equal(hit, 1)
        assert.deepEqual(before(), initial)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        assert.deepEqual(pending.state, borrowed, 'failed11880 does not write through borrowed pending history/genome')
        const entry = protocol.byName.get('CSProtoUseGeneFruitReq'),
            frame = { id: entry.id, seq: 7000, payload: protocol.encode(entry.req, request(fruits[0])) },
            cache = new ReplayWindow()
        let bluePackets
        const deliver = () => {
            const old = cache.find(frame)
            if (old) return old
            bluePackets = f.game.dispatch(f.session, frame)
            const bytes = bluePackets.map((p) => encodeFrame(p, p.payload))
            cache.save(frame, bytes)
            return bytes
        }
        const blueWire = deliver()
        assert.deepEqual(deliver(), blueWire)
        assert.equal(stock(fruits[0].id), 2)
        assert.deepEqual(petFruitUseFacts(f.state()).geneRarities, [2])
        assert.equal(complete(4060401), true)
        assert.equal(complete(4060404), false, 'DNA rarity3 is not a purple item: current common rarity2 remains blue')
        assert.equal(complete(4060405), false)
        assert.equal(
            decodeJourney(bluePackets).journey_target.find((r) => r.target_id === 4060401).target_reward_status,
            1,
        )
        assert(bluePackets.findIndex((p) => p.id === 11880) < bluePackets.findIndex((p) => p.id === entry.id))
        decodeJourney(send(fruits[1]))
        assert.equal(complete(4060404), true)
        assert.equal(complete(4060405), false)
        decodeJourney(send(fruits[2]))
        assert.equal(complete(4060405), true)
        assert.deepEqual(petFruitUseFacts(f.state()).geneRarities, [2, 3, 4])
        const potentialBefore = before(),
            potentialReq = { pet_id: petGuid, items: [{ item_id: 1700001, item_num: 1 }] }
        hit = 0
        protocol.encode = (name, value) => {
            if (name === protocol.byId.get(11880).rsp && ++hit === 1) throw Error('potential-use journey11880 codec')
            return encode(name, value)
        }
        try {
            assert.throws(() => f.call('LvUpComprehension', potentialReq), /potential-use journey11880 codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(before(), potentialBefore)
        const trained = f.call('LvUpComprehension', potentialReq)
        assert.equal(stock(1700001), 2)
        assert.equal(complete(4060304), true)
        assert.equal(decodeJourney(trained).journey_target.find((r) => r.target_id === 4060304).target_reward_status, 1)
        assert.equal(petFruitUseFacts(f.state()).revision, 4)
        // Qualification-only negative clones; no forged sender or extra gameplay scenario.
        for (const qualify of [
            (p) => {
                p.type = 2
            },
            (p) => {
                p.guid = permanentPetGuid(f.session.id + 1, 1)
            },
        ]) {
            const clone = structuredClone(f.state())
            delete clone.petFruitUseProgress
            const selected = clone.pets.find((p) => p.guid === petGuid)
            qualify(selected)
            assert.equal(
                recordSuccessfulPetFruitUse(tables, clone, selected, new Map([[fruits[0].id, 1]]), 'gene'),
                false,
            )
            assert.equal(clone.petFruitUseProgress, undefined)
        }
        const facts = structuredClone(petFruitUseFacts(f.state())),
            removed = structuredClone(f.state())
        removed.pets = []
        assert.equal(
            petFruitUseValue(tables, removed, [16016, 4, 1]),
            1,
            'completed use fact survives later roster removal',
        )
        f.store.close()
        closed = true
        coldStore = new Store(file)
        const coldGame = new Game(protocol, coldStore, tables, { clock: () => 1800000300, rng: () => 0 }),
            session = {},
            enter = protocol.byName.get('CSProtoEnterGame')
        coldGame.dispatch(session, { id: enter.id, seq: 1, payload: protocol.encode(enter.req, { open_id: f.name }) })
        const saved = coldStore.load(session.id).state
        assert.deepEqual(petFruitUseFacts(saved), facts)
        assert(goals.every((id) => saved.journey.targets[id].complete))
    } finally {
        if (!closed) f.store.close()
        coldStore?.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
