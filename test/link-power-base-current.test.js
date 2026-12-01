import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { syncLinkPower } from '../src/currency.js'

test('current initial20 plus level20 grants41 and migrates v1 technology and extra credits once with rollback', () => {
    const f = petModelFixture('link-power-base-current'),
        { protocol } = f,
        encode = protocol.encode
    const power = (state) => state.player.attr_infos.attrs.find((row) => row.attr_id === 22).attr_val
    try {
        assert.equal(power(f.state()), '20')
        const packets = f.call('GMCommand', modelCommand('level', [20])),
            data = protocol.decode(
                'PlayerData',
                packets.find((p) => p.id === protocol.byName.get('CSProtoSyncPlayerData').id).payload,
            )
        assert.equal(data.basic_info.lv, 20)
        assert.equal(data.attr_infos.attrs.find((row) => row.attr_id === 22).attr_val, '41')
        assert.equal(f.state().linkPowerLedger.initialTotal, '20')
        assert.equal(f.state().linkPowerLedger.levelTotal, '21')
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted saved v1 account, not a claim of learning this technology
            // or acquiring the seven extra points through this test's gameplay.
            state.home.technology.levels[30118] = { level: 1 }
            state.linkPowerLedger = {
                version: 1,
                levelTotal: '21',
                technologyTotal: '8',
                extraTotal: '7',
                legacyBalance: '0',
            }
            state.player.attr_infos.attrs.find((row) => row.attr_id === 22).attr_val = '36'
        })
        const before = f.state(),
            responseType = protocol.byName.get('CSProtoGachaData').rsp
        protocol.encode = function (name, value) {
            if (name === responseType) throw Error('link-power base migration rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('GachaData'), /link-power base migration rollback/)
        protocol.encode = encode
        assert.deepEqual(f.state().linkPowerLedger, before.linkPowerLedger)
        assert.equal(power(f.state()), '36')
        const migrated = f.call('GachaData'),
            syncId = protocol.byName.get('CSProtoSyncPlayerData').id,
            sync = protocol.decode('PlayerData', migrated.find((p) => p.id === syncId).payload)
        assert.equal(sync.attr_infos.attrs.find((row) => row.attr_id === 22).attr_val, '56')
        assert(migrated.findIndex((p) => p.id === syncId) < migrated.findIndex((p) => p.id === 9700))
        assert.equal(f.state().linkPowerLedger.version, 2)
        assert.equal(f.state().linkPowerLedger.technologyTotal, '8')
        assert.equal(f.state().linkPowerLedger.extraTotal, '7')
        f.store.transact(f.session.id, 0, (state) => {
            assert.equal(syncLinkPower(f.tables, state), false)
            assert.equal(syncLinkPower(f.tables, state), false)
        })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(power(f.state()), '56')
        // A balance already containing the base, but with no old source ledger,
        // must not import that base as another twenty independent points.
        const unversioned = structuredClone(f.state())
        delete unversioned.linkPowerLedger
        unversioned.home.technology.levels = {}
        unversioned.player.attr_infos.attrs.find((row) => row.attr_id === 22).attr_val = '41'
        syncLinkPower(f.tables, unversioned)
        assert.equal(power(unversioned), '41')
        assert.equal(unversioned.linkPowerLedger.extraTotal, '0')
        f.store.flushPending()
        const saved = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        )
        assert.equal(power(saved), '56')
        assert.equal(saved.linkPowerLedger.initialTotal, '20')
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
