import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { ErrorCode } from '../src/error-codes.js'

test('current11246 in a shared run records poses in the shared authority and relays11247 to peers only', () => {
    const f = sharedSceneFixture(),
        run = () => f.runs.read(f.room().run_id),
        hero = (who) => currentMapFormation(f.state(who)).control,
        enemy = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString(),
        id = (name) => protocol.byName.get(name).id,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        syncs = (packets) => packets.filter((packet) => packet.id === id('SCProtoSkillMovePointSync')),
        point = (index, x) => ({ index, pos: { x, y: 2, z: -3 }, dir: { y: 4 } })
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
        const before = structuredClone(run()),
            peerBefore = structuredClone(f.state(0)),
            ownBefore = structuredClone(f.state(1))
        // Player 0 is the current NPC controller of the active wave.
        const first = f.call(0, 'ReportSKillVector3', {
            tar_id: enemy,
            skill_move_points: [point('M', 10), point('N', 20)],
        })
        const ack = first.find((packet) => packet.id === id('CSProtoReportSKillVector3')),
            sent = syncs(first)
        assert(ack)
        assert.equal(ack.payload.length, 0)
        assert.equal(sent.length, 1)
        assert.equal(sent[0].recipient, f.id(1), 'the reporting client already owns its local pose cache')
        assert.deepEqual(decode(sent[0]), {
            unit_id: enemy,
            skill_move_points: [point('M', 10), point('N', 20)],
        })
        const saved = run()
        assert.equal(saved.revision, before.revision + 1)
        assert.deepEqual(saved.encounter.skill_positions[enemy], {
            M: point('M', 10),
            N: point('N', 20),
        })
        assert.deepEqual(f.state(0), peerBefore, 'the pose cache is shared authority, not peer state')
        assert.deepEqual(f.state(1), ownBefore)
        assert.equal(f.state(0).world.skillPositionRecords, undefined)
        // Same index overwrites, a new index appends; nothing is duplicated.
        const second = f.call(0, 'ReportSKillVector3', {
            tar_id: enemy,
            skill_move_points: [point('M', 11), point('O', 30)],
        })
        assert.deepEqual(Object.keys(run().encounter.skill_positions[enemy]), ['M', 'N', 'O'])
        assert.deepEqual(run().encounter.skill_positions[enemy].M.pos, { x: 11, y: 2, z: -3 })
        assert.equal(syncs(second).length, 1)
        // A personal hero is reported by its owner and relayed to the other side.
        const own = f.call(1, 'ReportSKillVector3', {
            tar_id: hero(1).guid,
            skill_move_points: [point('H', 40)],
        })
        assert.equal(syncs(own).length, 1)
        assert.equal(syncs(own)[0].recipient, f.id(0))
        assert.deepEqual(run().encounter.skill_positions[hero(1).guid], { H: point('H', 40) })
        // Rejections leave both the run and the profiles untouched.
        const rejected = structuredClone(run())
        assert.throws(
            () =>
                f.call(1, 'ReportSKillVector3', {
                    tar_id: enemy,
                    skill_move_points: [point('X', 1)],
                }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.throws(
            () => f.call(0, 'ReportSKillVector3', { tar_id: enemy, skill_move_points: [{ index: '', pos: {} }] }),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => f.call(0, 'ReportSKillVector3', { tar_id: '0', skill_move_points: [point('X', 1)] }),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () =>
                f.call(0, 'ReportSKillVector3', {
                    tar_id: enemy,
                    skill_move_points: Array.from({ length: 129 }, (_, i) => point('P' + i, i)),
                }),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => f.call(0, 'ReportSKillVector3', { tar_id: enemy, skill_move_points: [point('X', 1)], clear: true }),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        assert.deepEqual(run(), rejected)
        // A codec failure rolls the shared write back with the packet.
        const originalPacket = f.game.packet,
            retry = { tar_id: enemy, skill_move_points: [point('R', 50)] }
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'SCProtoSkillMovePointSync') throw Error('injected-shared-position-output')
                return originalPacket.call(this, name, ...args)
            }
            assert.throws(() => f.call(0, 'ReportSKillVector3', retry), /injected-shared-position-output/)
        } finally {
            f.game.packet = originalPacket
        }
        assert.deepEqual(run(), rejected)
        assert.equal(syncs(f.call(0, 'ReportSKillVector3', retry)).length, 1)
        assert.deepEqual(run().encounter.skill_positions[enemy].R, point('R', 50))
    } finally {
        f.close()
    }
})
