import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { readOnlyQueryNames, mailboxQueryNames, conditionalMallQueries } from '../src/read-query-paths.js'

function freeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
    for (const child of Object.values(value)) freeze(child)
    return Object.freeze(value)
}

test('audited current query routes preserve ordered wire output on frozen pending reads without full copies, transactions or writes', () => {
    const f = achievementFixture('read-query-paths-current'),
        { game, store, session, protocol, tables } = f,
        read = store.read,
        load = store.load,
        transact = store.transact,
        stringify = JSON.stringify,
        encode = protocol.encode,
        id = session.id
    game.syncOptimization = false
    let sequence = 1000
    const call = (name, request = {}) => {
        const entry = protocol.byName.get(name) ?? protocol.byName.get(`CSProto${name}`)
        return game.dispatch(session, {
            id: entry.id,
            seq: sequence++,
            pushSeq: 7,
            payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
        })
    }
    const saved = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(id),
        wire = (packets) =>
            packets.map(({ id, payload, seq, pushSeq }) => ({
                id,
                payload: payload?.toString('hex'),
                response: !!seq,
                pushSeq: pushSeq ?? 0,
            }))
    try {
        // Preserve the existing initial mailbox/observer preparation once.
        f.call('GetMailboxSummary')
        const current = f.state(),
            version = current.mailboxV1.version,
            shop = tables.get('shop')[0].shopId,
            cases = [
                [
                    'PlayerInfo',
                    {
                        types: [1],
                        player_ids: [id],
                        dungeon_query_list: [
                            { campaign_type: 101, dungeon_system_id: tables.get('dungeon_material')[0].id },
                        ],
                    },
                ],
                ['CharDataGetAll', {}],
                ['VerifyClientCondition', { key: 1101, args: [330001, 1] }],
                ['FriendRecommend', {}],
                ['PlayableGetSaveData', { play_ids: [1] }],
                ['GetMaxArealine', { area_id: current.world.map_id }],
                ['QueryHomeVisitorCount', { creator_id: id }],
                ['QueryHomeVisitRecord', { query_own: true }],
                ['QueryHomeVisitorList', { query_own: true }],
                ['ChatGetIsolateList', {}],
                ['AbyssData', {}],
                ['ClientQueryObjInfo', { obj_id: [0xffffffff] }],
                ['ClientQueryGridObjs', { obj_indexs: [{ x: 0, z: 0 }] }],
                ['SCProtoDynamicObjInfosReq', { u32: current.world.map_id }],
                ['ShopInfoReq', { shop_id: shop }],
                ['ListShopArrayItems', { shop_ids: [shop] }],
                ['PlayerMallGetRechargeDiamond', {}],
                ['PlayerMallGetDiamondGoodsList', { diamond_shop_id: 201 }],
                ['PlayerMallBatchGetDiamondGoodsList', { diamond_shop_id_list: [201, 401] }],
                ['PlayerMallGetPayGoodsList', { pay_shop_id: 202 }],
                ['PlayerMallBatchGetPayGoodsList', { pay_shop_id_list: [202, 701] }],
                ['MallReddotSet', {}],
                ['GetRechargePopupData', {}],
                ['GachaHistory', { gacha_type: tables.get('gacha')[0].gachaType, cursor: '0', select_num: 1 }],
                ['GetMailboxSummary', { known_mailbox_version: version }],
                ['ListMails', { list_type: 1, limit: 1, known_mailbox_version: version }],
                ['SyncMailbox', { since_version: version, max_deltas: 1 }],
            ]
        const routed = new Set(cases.map(([name]) => protocol.byName.get(name)?.name ?? `CSProto${name}`))
        assert.deepEqual(
            routed,
            new Set([...readOnlyQueryNames, ...mailboxQueryNames, ...conditionalMallQueries.keys()]),
        )
        game.queryReadOptimization = false
        const baseline = cases.map(([name, request]) => wire(call(name, request)))
        game.queryReadOptimization = true
        store.transact(id, 0, () => {}, { defer: true })
        const pending = store.pending.get(id),
            before = saved(),
            memoryBefore = stringify(pending.state),
            changes = store.db.prepare('SELECT total_changes() AS n').get().n
        store.read = function (account, fn, ...args) {
            return read.call(this, account, (state) => fn(freeze(state)), ...args)
        }
        store.load = () => {
            throw Error('unexpected full-profile load')
        }
        store.transact = () => {
            throw Error('unexpected query transaction')
        }
        JSON.stringify = function (value, ...args) {
            assert.notEqual(value, pending.state, 'a read must not serialize the whole player')
            return stringify(value, ...args)
        }
        cases.forEach(([name, request], index) => assert.deepEqual(wire(call(name, request)), baseline[index], name))
        const playerInfo = protocol.byName.get('CSProtoPlayerInfo')
        protocol.encode = function (type, ...args) {
            if (type === playerInfo.rsp) throw Error('read-query-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.call('PlayerInfo', { types: [1], player_ids: [id] }), /read-query-codec/)
        assert.equal(store.pending.get(id), pending)
        assert.equal(stringify(pending.state), memoryBefore)
        assert.deepEqual(saved(), before)
        assert.equal(store.db.prepare('SELECT total_changes() AS n').get().n, changes)
    } finally {
        JSON.stringify = stringify
        protocol.encode = encode
        store.read = read
        store.load = load
        store.transact = transact
        store.close()
    }
})
