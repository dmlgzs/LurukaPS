import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { gmRosterCatalogue } from '../src/gm-roster-catalogue.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'

test('world-chat all-pets works from normal empty ownership and pays new report history without replaying it on aliases or login', () => {
    const f = petModelFixture('gm-all-pets-normal-current'),
        catalogue = gmRosterCatalogue(f.tables),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        reports = (packets) => packets.filter((p) => p.id === 11023).map(decode),
        petSnapshot = () => f.state().pets.map((p) => ({ guid: p.guid, config: p.config_id, box: p.box_id })),
        encode = f.protocol.encode,
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id)
    try {
        assert.equal(f.state().starterProfile.mode, 'normal')
        assert.equal(f.state().pets.length, 0)
        f.call('MultiCampaignPlayerLoaded')
        const before = f.state(),
            sql = disk(),
            reportType = f.protocol.byId.get(11023).rsp,
            input = { target: { chat_type: 2 }, type: 0, msg: Buffer.from('/giveallpets').toString('base64') }
        f.protocol.encode = function (type, ...args) {
            if (type === reportType) throw Error('normal-bulk-pets-report-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.call('AddChat', input), /normal-bulk-pets-report-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        const packets = f.call('AddChat', input),
            notifications = reports(packets),
            reportAt = packets.findIndex((p) => p.id === 11023),
            petsAt = packets.findIndex((p) => p.id === 6517),
            ackAt = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAddChat').id)
        assert.deepEqual(
            f
                .state()
                .pets.map((p) => p.config_id)
                .sort((a, b) => a - b),
            catalogue.pets,
        )
        assert.equal(new Set(f.state().pets.map((p) => p.guid)).size, catalogue.pets.length)
        assert(f.state().pets.every((p) => p.type === 1 && petModelEligibility(f.tables, p.config_id).eligible))
        assert(catalogue.excludedPets.every((excluded) => !f.state().pets.some((p) => p.config_id === excluded.id)))
        assert(notifications.length > 0)
        assert(reportAt >= 0 && petsAt > reportAt && ackAt > petsAt)
        assert.equal(notifications.filter((r) => r.pet_id === 500001).length, 1)
        assert.equal(f.state().petHandbook[500001].report_reward_times, 1)
        assert(notifications.every((r) => r.report_reward_times === 1))
        const held = petSnapshot(),
            book = structuredClone(f.state().petHandbook),
            repeated = f.call('GMCommand', modelCommand('allpets', []))
        assert.equal(reports(repeated).length, 0)
        assert.deepEqual(petSnapshot(), held)
        assert.deepEqual(f.state().petHandbook, book)
        const login = f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(reports(login).length, 0)
        assert.deepEqual(petSnapshot(), held)
        assert.deepEqual(f.state().petHandbook, book)
        assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM chat_messages').get().n, 0)
        for (const packet of packets) {
            const entry = f.protocol.byId.get(packet.id)
            assert(entry)
            f.protocol.decode(entry.rsp, packet.payload)
        }
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
