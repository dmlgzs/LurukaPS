import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { arenaSpConfig } from '../src/npc-kibo-sp.js'
import { ErrorCode } from '../src/error-codes.js'

test('GM duelsp fills the current own hand card through10009, preserves inventory and rolls back failed output', () => {
    const f = npcArenaFixture('gm-arena-sp-current')
    try {
        f.prepare()
        f.call('GMCommands', { cmds: [{ command: Buffer.from('give 5 500399 1').toString('base64') }] })
        const floating = f.state().pets.find((pet) => pet.config_id === 500399),
            formation = structuredClone(f.state().kiboDuelGroups[0])
        formation.pet_guids[7] = { id: floating.guid, is_trial: false }
        f.call('KiboDuelGroupChange', { type: 6, group: formation })
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        const run = () => f.state().combat.npcDuel,
            card = Object.values(run().actors).find((a) => a.camp === 1 && a.config_id === 500399),
            gm = (selector) =>
                f.call('GMCommands', { cmds: [{ command: Buffer.from(`duelsp ${selector}`).toString('base64') }] }),
            original = f.game.packet,
            before = structuredClone(f.state()),
            sql = f.sql()
        assert(card && !run().in_fight[card.uuid])
        assert.equal(f.state().combat.entities[card.uuid].sp, 0)
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoObjBattleInfoSync') throw Error('duelsp-codec')
                return original.call(this, name, ...args)
            }
            assert.throws(() => gm('500399'), /duelsp-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.game.packet = original
        }
        const packets = gm('500399'),
            max = arenaSpConfig(f.tables, card.config_id).max,
            info = f
                .decode(packets, 'CSProtoObjBattleInfoSync')
                .flatMap((p) => p.infos)
                .find((r) => r.uuid === card.uuid)
        assert.equal(max, 560)
        assert.equal(info.sp, max)
        assert.equal(info.hp, before.combat.entities[card.uuid].hp)
        assert.equal(info.alive_state, 0)
        assert.equal(run().pet_sp[card.uuid].milli, max * 1000)
        assert.deepEqual(f.state().pets, before.pets, 'permanent pet profiles are not changed')
        assert.deepEqual(run().in_fight, before.combat.npcDuel.in_fight)
        const again = gm(card.source_guid)
        assert.equal(f.state().gmHistory.at(-1).args[0], card.source_guid, 'uint64 source GUID stays exact')
        assert.equal(f.state().combat.entities[card.uuid].sp, max)
        assert.equal(
            f.decode(again, 'CSProtoObjBattleInfoSync').length,
            0,
            'normal delta optimization suppresses an unchanged repeated fill',
        )
        f.advance(100)
        f.tick()
        assert.equal(f.state().combat.entities[card.uuid].sp, max, 'a hand card does not auto-spend the test energy')
        const active = Object.values(run().actors).find((a) => a.camp === 1 && run().in_fight[a.uuid]),
            enemy = Object.values(run().actors).find((a) => a.camp === 2)
        assert.throws(
            () => gm(active.uuid),
            (e) => e.code === ErrorCode.InvalidLogic,
        )
        assert.throws(
            () => gm(enemy.uuid),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => gm('invalid'),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
    } finally {
        f.close()
    }
})
