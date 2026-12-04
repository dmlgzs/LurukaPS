import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { playerIsInBattle } from '../src/player-battle-state.js'

test('current forced player task-story exit suppresses enemy return-home while retaining actor life and ordinary reset semantics', () => {
    const f = petModelFixture('hatred-task-story-exit-current'),
        packet = f.game.packet,
        resetId = f.protocol.byName.get('CSProtoHatredResetSync').id,
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id)
    try {
        f.store.transact(f.session.id, 1800000000, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const fixed = currentFixedGroup(f.tables, f.state(), { minHp: 2 }),
            enemy = fixed.ids[0],
            manager = f.state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control,
            player = String(f.session.id),
            engage = () => {
                f.call('ObjHatredIncSync', { inc: true, info: { id: enemy, player_obj_ids: [f.session.id] } })
                f.call('PlayerHatredIncSync', { inc: true, info: { id: player, target_obj_ids: [enemy] } })
                assert(playerIsInBattle(f.state()))
            },
            reset = (data) => decode(f.call('HatredResetSync', data).find((p) => p.id === resetId))
        f.call('TryCreateWorldObj', { objs: fixed.ids })
        f.call('BattleInfoReduce', {
            base_time: '1800000000000',
            uint64_dic: [hero, enemy],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -1,
                        dmg_inc_id: 1,
                        verify_info: { op_time: '0' },
                    },
                },
            ],
        })
        assert.equal(f.state().combat.entities[enemy].hp, fixed.definitions[0].max_hp - 1)
        engage()
        const before = f.state(),
            saved = disk(),
            request = { is_player: true, obj_id: player, force_reset: true }
        f.game.packet = function (id, value, ...args) {
            if (id === resetId) throw Error('story-exit-codec')
            return packet.call(this, id, value, ...args)
        }
        assert.throws(() => f.call('HatredResetSync', request), /story-exit-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), saved)
        f.game.packet = packet
        const response = reset(request)
        // Current OnSocket10807 -> OnResetHatred -> ShouldSuppressEnemyResetToHome:
        // only a player response with reason1 brackets RemoveNode in suppression.
        assert.equal(response.is_player, true)
        assert.equal(response.obj_id, player)
        assert.equal(response.reason, 1)
        assert(!playerIsInBattle(f.state()))
        assert.deepEqual(f.state().combat.entities, before.combat.entities)
        assert.deepEqual(f.state().combat.enemyActivations, before.combat.enemyActivations)
        assert.deepEqual(f.state().combat.hurt_receipts, before.combat.hurt_receipts)
        assert.deepEqual(f.state().worldObjects, before.worldObjects)
        f.call('TryCreateWorldObj', { objs: fixed.ids })
        assert.equal(f.state().combat.entities[enemy].hp, fixed.definitions[0].max_hp - 1)
        engage()
        assert.equal(
            reset({ is_player: true, obj_id: player }).reason ?? 0,
            0,
            'ordinary death/transfer exit keeps its reason',
        )
        assert(!playerIsInBattle(f.state()))
        engage()
        assert.equal(
            reset({ is_player: false, obj_id: enemy, force_reset: true }).reason ?? 0,
            0,
            'object reset is not a player story exit',
        )
        assert(!playerIsInBattle(f.state()))
        assert.equal(f.state().combat.entities[enemy].hp, fixed.definitions[0].max_hp - 1)
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
