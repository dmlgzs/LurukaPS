import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { gridAnchor } from '../src/home-grid.js'
import { achievementCatalogue } from '../src/achievements.js'
import { fieldReclamationValue } from '../src/field-reclamation-progress.js'

test('current hundred-field achievement consumes the existing accepted-open ledger and completes only at a real final open', () => {
    const f = petModelFixture('cultivated-hundred-current'),
        row = f.tables.find('achievement', 2010007),
        saved = () => f.state().achievements.entries[row.id],
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        fieldType = f.tables.find('home_fieldtype', 1),
        refresh = () => f.call('EnterHome', { creator_id: f.session.id }),
        edit = (fn) => f.store.transact(f.session.id, 0, fn),
        open = () => {
            const packets = f.call('FieldOpen', {
                    field_type: fieldType.id,
                    locate: { block_id: 102, anchor: gridAnchor(-50, 10), direction: 0 },
                }),
                entry = f.protocol.byName.get('CSProtoFieldOpen')
            return { packets, build: f.protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload) }
        }
    try {
        assert.equal(row.finishCondition, '12066#100')
        assert(achievementCatalogue(f.tables).rules.get(row.id).supported)
        edit((s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.player.basic_info.lv = 30
            delete s.home.reclamationProgress
            s.achievements.entries[row.id] = { value: row.param, finishTime: 0, claimed: false }
        })
        refresh()
        assert.equal(saved().value, 0, 'already owned fields and an unfinished UI value do not prove past opens')
        edit((s) => {
            // Trusted99-open checkpoint of the existing ledger, not99 replayed
            // operations or a new history inferred from the current field count.
            s.home.reclamationProgress = {
                version: 1,
                countsByType: { [fieldType.id]: row.param - 1 },
                lastGuid: 1000,
                lastFieldType: fieldType.id,
            }
            s.home.nextBuildGuid = 1001
        })
        refresh()
        assert.equal(saved().value, 99)
        assert.equal(saved().finishTime, 0)
        const before = f.state(),
            sql = disk(),
            syncType = f.protocol.byName.get('CSProtoAchievementSync').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === syncType) throw Error('hundred-fields-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => open(), /hundred-fields-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        const result = open()
        assert.equal(fieldReclamationValue(f.state(), [12031, 0, 1]), 100)
        assert.equal(fieldReclamationValue(f.state(), [12066, 100]), 100)
        assert.equal(saved().value, row.param)
        assert(saved().finishTime > 0)
        assert(result.packets.some((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id))
        const receipt = structuredClone(saved())
        assert.equal(open().build.guid, result.build.guid)
        assert.deepEqual(saved(), receipt)
        f.call('FieldClose', { field_id: result.build.guid })
        assert.equal(fieldReclamationValue(f.state(), [12066, 100]), 100)
        f.call('AchievementReward', { u32: row.id })
        assert.equal(saved().claimed, true)
        const claimed = structuredClone(saved())
        f.call('AchievementReward', { u32: row.id })
        assert.deepEqual(saved(), claimed)
        assert.deepEqual(JSON.parse(disk().state).achievements.entries[row.id], claimed)
        edit((s) => {
            delete s.home.reclamationProgress
        })
        refresh()
        assert.deepEqual(saved(), claimed, 'a valid old terminal is retained without manufacturing source history')
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
