import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { seedPlayer } from '../src/player.js'
import { adminResourceTypes } from '../src/admin-resources.js'
import { validateRewardDefinitions } from '../src/reward-definitions.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

// The message that tells the client about each kind of new ownership. Titles
// are not pushed: the client asks for the list when it opens the title page.
const announced = {
    13: 'CSProtoHomeSync',
    14: 'CSProtoPetEggInfoSync',
    20: 'CSProtoTaskSync',
    25: 'CSProtoRideMountInfo',
    26: 'CSProtoStandPlatesBagInfo',
    28: 'CSProtoReadHandbookInfoSync',
    33: 'CSProtoUpdateOrnament',
    34: 'SCProtoClothesInfoSync',
    37: 'CSProtoPetSkinInfoSync',
    39: 'SCProtoHeroSkinMessageSync',
    40: 'CSProtoHomeSync',
    41: 'SCProtoVehicleDataSync',
}
async function fixture(t) {
    const server = await startServer(
        {
            ...configuration(),
            host: '127.0.0.1',
            publicHost: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            adminEnabled: true,
            adminHost: '127.0.0.1',
            adminPort: 0,
            adminKey: 'admin-resources-test-only-administrator-key',
            database: ':memory:',
            diagnosticsFile: '',
            entryWorldChatNoticeDelayMs: 3600000,
        },
        { info() {}, warn() {} },
    )
    const client = await connectObtClient(server)
    t.after(async () => {
        await client.close()
        await server.close()
    })
    return { server, client, gm: server.admin.gm, tables: server.game.tables }
}

test('panel catalogue lists every grantable type with names, valid definitions and no default appearances', async (t) => {
    const { gm, tables } = await fixture(t)
    const { types } = gm.resourceMetadata()
    assert.deepEqual(
        types.map((row) => row.id).sort((a, b) => a - b),
        [1, 3, 5, 9, 10, 13, 14, 17, 20, 25, 26, 28, 33, 34, 37, 39, 40, 41],
    )
    assert.match(types.find((row) => row.id === 20).warning, /任务/)
    for (const type of types) {
        const rows = gm.resourceRows(type.id)
        assert.equal(gm.resources(type.id, '', 1).total, rows.length)
        assert.equal(new Set(rows.map((row) => row.id)).size, rows.length)
        // Three currencies need a recipient context and cannot be mailed.
        for (const row of rows) {
            assert(row.name && !row.name.startsWith('未命名'), JSON.stringify(row))
            if (type.id !== 10)
                validateRewardDefinitions(tables, [{ itemtype: type.id, itemid: row.id, itemnum: type.maximum ?? 1 }])
        }
    }
    const ids = (type) => gm.resourceRows(type).map((row) => row.id)
    assert.equal(ids(33).length, tables.get('accessory_customed').length)
    assert(!ids(37).includes(tables.get('pet_skin').find((row) => row.isNormal === 1).id))
    assert(!ids(39).some((id) => tables.find('hero', id)))
    assert(!ids(17).includes(171000))
    assert.equal(gm.resources(20, '波丽的感谢信', 1).total, 1)
})

test('added types reach the client when granted offline, claimed from a mail or granted online', async (t) => {
    const { server, client, gm, tables } = await fixture(t),
        { protocol } = server,
        added = adminResourceTypes.filter((type) => ![1, 3, 5, 9, 10].includes(type))
    assert.deepEqual(new Set([...Object.keys(announced).map(Number), 17]), new Set(added))
    const pick = (type, index) => gm.resourceRows(type).at(-1 - index).id
    const id = server.store.login('admin-resources', (id, open) => seedPlayer(tables, id, open, { mode: 'normal' })).id
    const give = (type, item, expectedOnline) => {
        const result = gm.execute({
            playerId: id,
            expectedOnline,
            requestId: randomUUID(),
            command: 'give',
            args: [type, item, 1].map(String),
        })
        assert.equal(result.status, 200, `${type}:${item} ${result.body.message}`)
    }
    const received = async (from, type, item, name = announced[type]) => {
        // An equipment recipe arrives as the accessory it produced.
        const shown = type === 33 ? tables.find('accessory_customed', item).accessoryId : item
        const text =
            type === 17
                ? JSON.stringify((await client.call('TitleGetList')).data)
                : client.trace
                      .slice(from)
                      .filter((frame) => protocol.byId.get(frame.id)?.name === name)
                      .map((frame) => JSON.stringify(protocol.decode(protocol.byId.get(frame.id).rsp, frame.payload)))
                      .join('\n')
        assert.match(text, new RegExp(`[:\\[,"]${shown}(?![0-9])`), `Type ${type} item ${item} was not sent`)
    }

    for (const type of added) give(type, pick(type, 0), false)
    assert.equal(await client.login('admin-resources'), id)
    await client.barrier()
    for (const type of added)
        await received(0, type, pick(type, 0), type === 33 ? 'CSProtoAllEquipOrnamentSync' : undefined)

    const sent = gm.sendMail({
        playerId: id,
        expectedOnline: true,
        requestId: randomUUID(),
        mail: {
            sender: '系统',
            title: '全部类型',
            content: '',
            attachments: added.map((type) => ({ type, id: pick(type, 1), count: 1 })),
        },
    })
    assert.equal(sent.status, 200, sent.body.message)
    const { mails } = (await client.call('ListMails', { list_type: 1 })).data,
        mail = mails.find((row) => Buffer.from(row.title, 'base64').toString() === '全部类型')
    assert.equal(mail.reward.rewards.length, added.length)
    const claimStart = client.trace.length,
        claimed = await client.call('MailClaim', {
            selector: 1,
            mails: [{ mail_id: mail.mail_id }],
            request_id: Buffer.alloc(16, 9).toString('base64'),
        })
    assert.equal(claimed.data.code, 0)
    await client.barrier()
    for (const type of added) await received(claimStart, type, pick(type, 1))

    for (const type of added) {
        const start = client.trace.length
        give(type, pick(type, 2), true)
        await client.barrier()
        await received(start, type, pick(type, 2))
    }
})
