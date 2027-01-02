import test from 'node:test'
import assert from 'node:assert/strict'
import { tables, protocol } from './team-v2-target-change-fixture.js'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { compileSharedTeamTarget } from '../src/team-v2-run-target.js'
import { sharedEnemyPackSupported } from '../src/team-v2-encounter.js'
import { sharedMarkerRewardSupported } from '../src/team-v2-run-ledger.js'
import { ErrorCode } from '../src/error-codes.js'

test('shared pack guard accepts only static FIX/DUNGEON packs', () => {
    for (const pack of [
        { levelPolicy: 3, specialCreateType: 0 },
        { levelPolicy: 2, specialCreateType: 0 },
        { levelPolicy: 2, specialCreateType: undefined },
        { levelPolicy: 3, specialCreateType: null },
    ])
        assert.equal(sharedEnemyPackSupported(pack), true, JSON.stringify(pack))
    for (const pack of [
        null,
        undefined,
        {},
        { levelPolicy: 0, specialCreateType: 0 },
        { levelPolicy: 1, specialCreateType: 0 },
        { levelPolicy: 4, specialCreateType: 0 },
        { levelPolicy: 3, specialCreateType: 1 },
        { levelPolicy: 3, specialCreateType: 2 },
        { levelPolicy: '3', specialCreateType: 0 },
    ])
        assert.equal(sharedEnemyPackSupported(pack), false, JSON.stringify(pack))
})

test('shared marker reward guard is driven by both worldmap reward columns', () => {
    for (const row of [
        {},
        { statusReward: '', stepRewards: '' },
        { statusReward: '  ', stepRewards: ' ' },
        { statusReward: null, stepRewards: undefined },
    ])
        assert.equal(sharedMarkerRewardSupported(row), true, JSON.stringify(row))
    for (const row of [
        null,
        { statusReward: '110004' },
        { statusReward: '|' },
        { stepRewards: '1#110004' },
        { statusReward: 0 },
    ])
        assert.equal(sharedMarkerRewardSupported(row), false, JSON.stringify(row))
})

test('current shared targets contain no variable-level/AI-hero pack and no rewarded marker', () => {
    let targets = 0,
        packUses = 0,
        markers = 0
    const scenes = new Set()
    for (const [typ, table] of [
        [101, 'dungeon_material'],
        [500, 'dungeon_weekly'],
        [1, 'dungeon_crisiscrusade'],
    ])
        for (const row of tables.get(table)) {
            let compiled
            try {
                compiled = compileSharedTeamTarget(tables, { typ, target: { dungeon_system_id: row.id } })
            } catch {
                continue
            }
            targets++
            scenes.add(compiled.route.scene.id)
            for (const stage of compiled.stages) {
                if (stage.type === 13) {
                    markers++
                    assert(
                        sharedMarkerRewardSupported(stage.row),
                        `${typ}/${row.id} marker ${stage.row.id} carries a reward`,
                    )
                    continue
                }
                if (stage.type !== 50) continue
                const group = tables.find('world_enemy_group', stage.row.expandId)
                for (const part of String(group?.enemyList ?? '').split('|').filter(Boolean)) {
                    const pack = tables.find('enemy_pack', Number(part))
                    packUses++
                    assert(
                        sharedEnemyPackSupported(pack),
                        `${typ}/${row.id} pack ${part} levelPolicy=${pack?.levelPolicy} specialCreateType=${pack?.specialCreateType}`,
                    )
                }
            }
        }
    assert(targets > 0)
    assert(scenes.size > 0)
    assert(packUses > 0)
    assert(markers > 0)
})

const interaction = (marker) => ({
    objs: [
        {
            obj: { obj_id: marker.row.id, complete: true, state_data: { step: 1, complete: true } },
            interact_type: 0,
        },
    ],
})

test('a rewarded marker is refused before it can advance the shared stage', () => {
    const marker = compileSharedTeamTarget(tables, { typ: 101, target: { dungeon_system_id: 10101 } }).stages[0],
        savedStatus = marker.row.statusReward,
        savedSteps = marker.row.stepRewards
    assert.equal(marker.type, 13)
    try {
        marker.row.statusReward = '110004'
        const f = sharedSceneFixture()
        try {
            f.call(0, 'MultiCampaignPlayerLoadFinish')
            f.call(1, 'MultiCampaignPlayerLoadFinish')
            const before = structuredClone(f.runs.read(f.room().run_id))
            assert.throws(
                () => f.call(0, 'WorldObjInteract', interaction(marker)),
                (error) => error.code === ErrorCode.FunctionClosed,
            )
            assert.deepEqual(f.runs.read(f.room().run_id), before, 'the refused marker must not advance')
        } finally {
            f.close()
        }
        marker.row.statusReward = savedStatus
        marker.row.stepRewards = '1#110004'
        const g = sharedSceneFixture()
        try {
            g.call(0, 'MultiCampaignPlayerLoadFinish')
            g.call(1, 'MultiCampaignPlayerLoadFinish')
            assert.throws(
                () => g.call(0, 'WorldObjInteract', interaction(marker)),
                (error) => error.code === ErrorCode.FunctionClosed,
            )
        } finally {
            g.close()
        }
    } finally {
        marker.row.statusReward = savedStatus
        marker.row.stepRewards = savedSteps
    }
})

test('the rewardless marker completes for two members and replays control on reconnect', () => {
    const f = sharedSceneFixture(),
        packetId = (name) => protocol.byName.get(name).id,
        agent = (stage) => ((3n << 56n) | BigInt(stage.row.id)).toString(),
        current = () => f.runs.read(f.room().run_id)
    try {
        const marker = f.compiled.stages[0],
            wave = f.compiled.stages[1]
        assert.equal(marker.type, 13)
        assert.equal(wave.type, 50)
        f.call(0, 'MultiCampaignPlayerLoadFinish')
        const waiting = structuredClone(current())
        assert.throws(
            () => f.call(1, 'WorldObjInteract', interaction(marker)),
            (error) => error.code === ErrorCode.TeamWaitStateSync,
            'a peer that has not reported its proxy keeps the marker closed',
        )
        assert.deepEqual(current(), waiting)
        f.call(1, 'MultiCampaignPlayerLoadFinish')
        f.call(0, 'WorldObjInteract', interaction(marker))
        assert.equal(current().encounter.stage_index, wave.index)
        const replay = f.call(0, 'MultiCampaignPlayerLoadFinish'),
            controls = replay.filter((packet) => packet.id === packetId('SCProtoControlChangeByAddNtf'))
        assert(
            controls.some(
                (packet) =>
                    protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload).agent_uid === agent(wave),
            ),
            'the controller reconnects and receives its current control replay',
        )
    } finally {
        f.close()
    }
})
