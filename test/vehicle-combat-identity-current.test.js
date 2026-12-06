import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { actor } from '../src/handlers/combat.js'
import { ErrorCode } from '../src/error-codes.js'

test('current combat actor32 requires the owned vehicle definition before an invalid SkillStart can enter battle state', () => {
    const f = petModelFixture('vehicle-combat-identity-current'),
        disk = () => f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state
    try {
        f.call('GMCommand', modelCommand('give', [41, 500930, 1]))
        const vehicle = f.state().vehicles.find((row) => row.conf_id === 500930),
            context = () => ({ tables: f.tables, state: f.state() })
        assert.equal(BigInt(vehicle.guid) >> 56n, 32n)
        assert.equal(actor(context(), vehicle.guid), vehicle.guid, 'Real owned vehicle identity remains admissible')
        const unknown = String(BigInt(vehicle.guid) + 10000n),
            hero = f.state().player.heros_info.heros[0],
            skillId = f.tables.find('hero', hero.conf_id).attackSkill,
            before = f.state(),
            persisted = disk(),
            pending = f.store.pending.get(f.session.id)
        // Deliberately invalid owner, using a real configured skill only to
        // reach the generic actor gate. This does not assert vehicles can cast
        // hero skills, nor fabricate a current vehicle skill producer.
        assert(skillId > 0)
        assert.throws(
            () => f.call('SkillStart', { unit_id: unknown, skill: { skill_id: skillId }, op_time: '1' }),
            (error) => error.code === ErrorCode.VehicleNotOwned,
        )
        assert.deepEqual(f.state(), before, 'Unregistered vehicle cannot create a ghost skill/cast record')
        assert.equal(disk(), persisted)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.store.transact(f.session.id, 0, (state) => {
            state.vehicles.find((row) => row.guid === vehicle.guid).conf_id = 0
        })
        const damaged = f.state()
        assert.throws(
            () => actor(context(), vehicle.guid),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(f.state(), damaged)
    } finally {
        f.store.close()
    }
})
