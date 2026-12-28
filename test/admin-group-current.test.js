import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { adminPanelFixture } from './helpers/admin-panel-fixture.js'

const ITEM = 501001
const amount = (state) =>
    state.player.sbag_infos.items.filter((row) => row.itemid === ITEM).reduce((sum, row) => sum + row.itemnum, 0)
const mail = { title: '批量邮件', sender: '系统', content: '给勾选的玩家', days: 7, attachments: [] }

test('one request grants, mails and kicks exactly the ticked players', async (t) => {
    const f = await adminPanelFixture(t),
        names = ['group-a', 'group-b', 'group-c'],
        [a, b, c] = names.map((name) => f.create(name)),
        client = await f.join('group-a')
    const before = [a, b, c].map((id) => amount(f.state(id))),
        body = { requestId: randomUUID(), playerIds: [b, a], args: ['3', String(ITEM), '7'] }
    const given = await f.request('give-many', body)
    assert.equal(given.status, 200, JSON.stringify(given.data))
    assert.deepEqual([given.data.sent, given.data.total, given.data.failed, given.data.mode], [2, 2, 0, 'many'])
    const again = await f.request('give-many', { ...body, playerIds: [a, b] })
    assert.equal(again.data.repeated, true, 'a retry is recognised in any order')
    assert.deepEqual(
        [a, b, c].map((id, index) => amount(f.state(id)) - before[index]),
        [7, 7, 0],
    )
    assert.equal((await f.request('give-many', { ...body, playerIds: [a, c] })).status, 409)
    await client.barrier()
    const bag = f.received(client, 'CSProtoSyncPlayerData').flatMap((row) => row.sbag_infos?.items ?? [])
    assert.equal(bag.findLast((row) => row.itemid === ITEM)?.itemnum, amount(f.state(a)), 'the online player saw it')

    const mailed = await f.request('mail-all', { requestId: randomUUID(), playerIds: [a, c], mail })
    assert.equal(mailed.status, 200, JSON.stringify(mailed.data))
    assert.equal(mailed.data.total, 2)
    const title = Buffer.from(mail.title).toString('base64')
    assert.deepEqual(
        [a, b, c].map((id) => f.state(id).mail.filter((row) => row.title === title).length),
        [1, 0, 1],
    )

    const kicked = await f.request('kick-many', { requestId: randomUUID(), playerIds: [a, b] })
    assert.equal(kicked.status, 200, JSON.stringify(kicked.data))
    assert.match(kicked.data.message, /1 位玩家踢下线.*其余 1 位/)
    while (f.server.admin.gm.online(a)) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal((await f.request('kick-many', { requestId: randomUUID(), playerIds: [a, b] })).status, 409)
    const { items } = (await f.request('operations?page=1')).data
    assert.deepEqual(
        items.slice(0, 3).map((row) => [row.command, row.mode]),
        [
            ['kick-many', 'many'],
            ['mail-many', 'many'],
            ['give-many', 'many'],
        ],
    )
})

test('a bulk request needs existing players and a listed resource', async (t) => {
    const f = await adminPanelFixture(t),
        id = f.create('group-check'),
        args = ['3', String(ITEM), '1']
    for (const [playerIds, status] of [
        [[], 400],
        [[id, id], 400],
        [['1'], 400],
        [[id, id + 1000], 404],
    ])
        for (const route of ['give-many', 'kick-many', 'mail-all'])
            assert.equal(
                (await f.request(route, { requestId: randomUUID(), playerIds, args, mail })).status,
                status,
                route + JSON.stringify(playerIds),
            )
    for (const bad of [['3', '1', '1'], ['999', '1', '1'], ['3', String(ITEM)], 'x'])
        assert.equal(
            (await f.request('give-many', { requestId: randomUUID(), playerIds: [id], args: bad })).status,
            400,
        )
    const refused = await f.request('give-many', {
        requestId: randomUUID(),
        playerIds: [id],
        args: ['3', String(ITEM), '-1'],
    })
    assert.equal(refused.data.sent, 0)
    assert.match(refused.data.message, new RegExp(`UID ${id}：`))
})
