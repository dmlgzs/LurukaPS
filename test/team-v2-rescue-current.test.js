import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { heroBattleLimits, heroModules } from '../src/battle.js'
import { ErrorCode } from '../src/error-codes.js'

test('current shared lethal-to-downed policy and cross-account rescue keep target ownership,progress and atomic rollback', () => {
    const f = sharedSceneFixture(),
        hero = (who) => currentMapFormation(f.state(who)).control,
        saved = (who) => f.state(who).player.heros_info.battle_infos.find((row) => row.hero_id === hero(who).guid),
        run = () => f.runs.read(f.room().run_id),
        enemy = Object.keys(run().encounter.entities)[0],
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        notices = (packets, name) => packets.filter((packet) => packet.id === protocol.byName.get(name).id).map(decode),
        rescue = (source, target, val) => ({
            rescue_infos: [{ from_uuid: hero(source).guid, tar_uuid: hero(target).guid, val }],
        })
    let index = 1
    const hurt = (who, delta) =>
        f.call(who, 'BattleInfoReduce', {
            base_time: String(BigInt(f.now()) * 1000n + BigInt(index)),
            uint64_dic: [enemy, hero(who).guid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: delta, dmg_inc_id: index++ } }],
        })
    try {
        for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
        f.call(0, 'WorldObjInteract', {
            objs: [
                {
                    obj: {
                        obj_id: f.compiled.stages[0].row.id,
                        complete: true,
                        state_data: { complete: true, step: 1 },
                    },
                },
            ],
        })
        const phase = run().phase,
            ownerHp = saved(0).hp
        const lethal = hurt(1, -0x7fffffff)
        assert.equal(saved(1).hp, 0)
        assert.equal(saved(1).alive_state, 2)
        assert(
            notices(lethal, 'CSProtoObjBattleInfoSync').some((value) =>
                value.infos.some((row) => row.uuid === hero(1).guid && row.alive_state === 2),
            ),
        )
        hurt(1, 100)
        assert.equal(saved(1).hp, 0, 'Ordinary positive HP delta cannot bypass rescue')
        assert.equal(saved(1).alive_state, 2)
        const request = rescue(0, 1, 1250),
            partial = f.call(0, 'RescueObj', request)
        assert.equal(saved(1).rescue_val, 1250)
        assert.equal(saved(1).hp, 0)
        assert.equal(saved(0).hp, ownerHp)
        assert.equal(notices(partial, 'CSProtoRescueObjNtf')[0].rescue_infos[0].final_val, 1250)
        assert(
            partial.some((packet) => packet.sceneScope?.startsWith('team-v2:') && packet.id === 10739),
            'Peer notification must use the shared run audience',
        )
        f.call(0, 'RescueCancel')
        assert.equal(saved(1).rescue_val, 1250, 'Releasing the button does not erase the target progress')
        const before = [0, 1].map((who) => structuredClone(f.state(who)))
        assert.throws(
            () =>
                f.call(0, 'RescueObj', {
                    rescue_infos: [
                        ...rescue(0, 1, 1).rescue_infos,
                        { from_uuid: hero(0).guid, tar_uuid: '9007199254740993', val: 1 },
                    ],
                }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.deepEqual(
            [0, 1].map((who) => f.state(who)),
            before,
            'A later invalid row rolls back both accounts',
        )
        const packet = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoRescueObjNtf') throw Error('injected-cross-rescue-notify')
                return packet.call(this, name, ...args)
            }
            assert.throws(() => f.call(0, 'RescueObj', rescue(0, 1, 8750)), /injected-cross-rescue-notify/)
        } finally {
            f.game.packet = packet
        }
        assert.deepEqual(
            [0, 1].map((who) => f.state(who)),
            before,
            'Completion output failure rolls back the remote HP and medicine observation',
        )
        f.sessions[1].entered = false
        try {
            assert.throws(
                () => f.call(0, 'RescueObj', request),
                (error) => error.code === ErrorCode.TeamTargetChanged,
            )
        } finally {
            f.sessions[1].entered = true
        }
        const position = { ...f.state(1).world.pos }
        f.store.transact(f.id(1), 0, (state) => {
            state.world.pos.x += 10000
        })
        try {
            assert.throws(
                () => f.call(0, 'RescueObj', request),
                (error) => error.code === ErrorCode.InteractDistanceTooFar,
            )
            assert.equal(saved(1).rescue_val, 1250, 'Cross-account range uses the target owner position')
        } finally {
            f.store.transact(f.id(1), 0, (state) => {
                state.world.pos = position
            })
        }
        assert.throws(
            () => f.call(0, 'RescueObj', rescue(1, 1, 1)),
            (error) => error.code === ErrorCode.HeroNotExist,
        )
        const complete = f.call(0, 'RescueObj', rescue(0, 1, 8750)),
            max = heroBattleLimits(heroModules(tables, f.state(1), hero(1))).hp,
            rate = Number(tables.get('game').find((row) => row.title === 'WORLD_HERO_REBORN_HP').value)
        assert.equal(
            saved(1).hp,
            Math.max(1, Math.floor((max * rate) / 10000)),
            'Existing explicit local completion policy remains unchanged',
        )
        assert.equal(saved(1).alive_state, 0)
        assert.equal(saved(1).rescue_val, 0)
        assert.equal(notices(complete, 'CSProtoRescueObjNtf')[0].rescue_infos[0].final_val, 10000)
        assert.deepEqual(f.state(0).combat.rescueSources, {})
        const restored = saved(1).hp
        f.call(0, 'RescueObj', rescue(0, 1, 8750))
        assert.equal(saved(1).hp, restored, 'A report arriving after completion does not heal again')
        hurt(0, -0x7fffffff)
        assert.equal(saved(0).alive_state, 2)
        f.call(0, 'RescueObj', rescue(0, 0, 10000))
        assert.equal(saved(0).alive_state, 0, 'Current OverHurtState self-source message remains supported')
        assert.equal(run().phase, phase)
        assert.equal(run().encounter.entities[enemy].hp, run().encounter.entities[enemy].max_hp)
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
