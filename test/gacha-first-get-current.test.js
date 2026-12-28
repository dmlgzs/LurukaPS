import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { GachaCatalog } from '../src/gacha.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { firstSoulessenceAcquisition, recordSoulessenceAcquisition } from '../src/soulessence-acquisition.js'

test('current paid gacha publishes first-get facts per item and retains them across rollback, replay and consumed soul stock', () => {
    const f = petModelFixture('gacha-first-get-current')
    try {
        const catalog = new GachaCatalog(f.tables),
            soulPool = catalog.configuration(10001),
            choices = parseRewards(soulPool.selfChooseuplist),
            drawEntry = f.protocol.byName.get('CSProtoGachaDraw'),
            reply = (packets) => f.protocol.decode(drawEntry.rsp, packets.find((p) => p.id === drawEntry.id).payload),
            draw = (pool_id = 1001, draw_count = 1) => reply(f.call('GachaDraw', { pool_id, draw_count }))
        f.store.transact(f.session.id, 0, (state) => {
            for (const id of new Set([1, 10].map((type) => catalog.types.get(type).costItem)))
                grantRewards(f.tables, state, [{ itemtype: 3, itemid: id, itemnum: 40 }])
        })
        const hero = draw().gacha_results[0]
        assert.equal(hero.main_item.item_type, 1)
        assert.equal(hero.main_item.first_get, true, 'current new marker/transform tips must use the acquisition fact')
        const duplicate = draw().gacha_results[0]
        assert.equal(duplicate.main_item.item_id, hero.main_item.item_id)
        assert.equal(duplicate.main_item.first_get, false)
        assert(duplicate.transform_item)
        f.call('GachaAimTarget', { pool_id: soulPool.gachaId, item_id: choices[0].itemid })
        const frame = {
                id: drawEntry.id,
                seq: 4000,
                payload: f.protocol.encode(drawEntry.req, { pool_id: soulPool.gachaId, draw_count: 10 }),
            },
            before = f.state(),
            encode = f.protocol.encode
        f.protocol.encode = function (name, ...args) {
            if (name.replace(/^cs\./, '') === 'SCDoGachaRsp') throw Error('injected first-get codec failure')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /first-get codec failure/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'failed reply must not consume tickets or persist seen definitions')
        const first = reply(f.game.dispatch(f.session, frame)),
            main = first.gacha_results.map((result) => result.main_item)
        assert(main.every((item) => item.item_type === 9 && item.item_id === choices[0].itemid))
        assert.deepEqual(
            main.map((item) => item.first_get),
            [true, ...Array(9).fill(false)],
        )
        const paid = f.state(),
            replay = reply(f.game.dispatch(f.session, frame))
        assert.deepEqual(replay.gacha_results, first.gacha_results)
        assert.deepEqual(f.state().player, paid.player)
        assert.deepEqual(f.state().gacha.history, paid.gacha.history)
        assert.deepEqual(f.state().soulessenceAcquisition, paid.soulessenceAcquisition)

        // One low-rarity result exercises the real consume path, not a direct
        // deletion. Only the random stream changes; no tables/probabilities do.
        f.game.rng = (maximum) => maximum - 1
        const low = draw().gacha_results[0].main_item
        assert.equal(low.item_type, 9)
        assert.equal(low.first_get, true)
        const owned = f.state().player.soulessence_infos.soulessences.find((item) => item.id === low.item_id)
        assert(owned)
        assert.equal(f.tables.find('soulessence', owned.id).rarity, 2)
        assert.equal(owned.lock, false, 'blue gacha souls can be decomposed without an unlock request')
        // An imported legacy checkpoint may lack both sidecar and history.
        // The still-owned instance is positive evidence before its consumption.
        f.store.transact(f.session.id, 0, (state) => {
            delete state.soulessenceAcquisition
            state.gacha.history = []
        })
        f.call('DecomposeSoulEssence', { guids: [owned.guid] })
        assert(!f.state().player.soulessence_infos.soulessences.some((item) => item.id === low.item_id))
        assert(f.state().soulessenceAcquisition.seen.includes(low.item_id))
        assert.equal(f.state().soulessenceAcquisition.complete, false)
        const reacquired = draw().gacha_results[0].main_item
        assert.equal(reacquired.item_id, low.item_id)
        assert.equal(reacquired.first_get, false, 'consumed inventory must not turn an old definition into NEW')

        f.game.rng = () => 0
        f.call('GachaAimTarget', { pool_id: soulPool.gachaId, item_id: choices[1].itemid })
        const unknown = draw(soulPool.gachaId).gacha_results[0].main_item
        assert.equal(unknown.item_id, choices[1].itemid)
        assert.equal(unknown.first_get, undefined, 'an incomplete legacy history cannot prove never-owned')
        assert(f.state().player.soulessence_infos.soulessences.some((item) => item.id === unknown.item_id))
        const savedKnowledge = f.state().soulessenceAcquisition
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(f.state().soulessenceAcquisition, savedKnowledge)
    } finally {
        f.store.close()
    }
})

test('retained uint64 draw history proves a consumed legacy soul without inventing a complete history or mutating prior drafts', () => {
    const history = [
            {
                record_id: '9007199254740993',
                pool_id: 10001,
                gacha_time: '1800000000',
                item: [{ item_type: 9, item_id: 10032, item_num: 1 }],
            },
        ],
        state = { player: { soulessence_infos: { soulessences: [] } }, gacha: { history } },
        before = structuredClone(history)
    assert.equal(firstSoulessenceAcquisition(state, 10032), false)
    assert.equal(state.soulessenceAcquisition.complete, false)
    assert.deepEqual(history, before)
    const prior = structuredClone(state.soulessenceAcquisition),
        draft = { ...state }
    recordSoulessenceAcquisition(draft, 10037)
    assert(draft.soulessenceAcquisition.seen.includes(10037))
    assert.deepEqual(state.soulessenceAcquisition, prior, 'new writes must fork a borrowed sidecar')
    assert.deepEqual(history, before)
})
