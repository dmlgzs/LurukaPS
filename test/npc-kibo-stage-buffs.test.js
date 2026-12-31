import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { arenaElementPacket } from '../src/npc-kibo-controls.js'
import fs from 'node:fs'
import { npcDuelEntry } from '../src/npc-kibo-duel.js'

const tables = new Tables(configuration().tables)
function fixture(duelId = 501) {
    const f = npcArenaFixture('npc-buff-stage', duelId)
    const decode = (packets) =>
        packets.map((packet) => ({
            id: packet.id,
            data: f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        }))
    const call = (name, r) => decode(f.call(name, r))
    const create = () => call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    f.prepare()
    create()
    f.ready()
    call('ControlMapAI', { control_type: 0, status: 1 })
    return {
        state: f.state,
        store: f.store,
        game: f.game,
        call,
        run: () => f.state().combat.npcDuel,
        set: (now) => f.advance(Math.round(now * 1000) - f.nowMs),
        tick: () => decode(f.tick()),
        reenter: () => {
            const group = structuredClone(f.state().kiboDuelGroups[0])
            f.coldLogin()
            assert.equal(f.state().multiCampaign, undefined)
            call('KiboDuelGetGroup', { u32: duelId })
            // 10751 rebuilds the locked prefix. The current preparation UI
            // must explicitly select the remaining owned slots again.
            call('KiboDuelGroupChange', { type: 6, group })
            return create()
        },
    }
}

function elements(packets, op = 10) {
    if (op === 10)
        return packets
            .filter((p) => p.id === 9204)
            .flatMap((p) =>
                p.data.add_elements.map((row) => {
                    assert.equal(row.element_guid, '0')
                    assert.equal(row.verify_source_type, 13)
                    assert.equal(row.attacker_id, row.creator_id)
                    assert.equal(row.executor_id, row.source_id)
                    return {
                        tar_id: row.executor_id,
                        buff: {
                            cfg_id: row.element_conf_id,
                            layer: row.number_layers,
                            attacker_id: row.attacker_id,
                            executor_id: row.executor_id,
                            source_id: row.source_id,
                            creator_id: row.creator_id,
                        },
                    }
                }),
            )
    return packets
        .filter((packet) => packet.id === 10706)
        .flatMap((packet) =>
            packet.data.battle_info
                .filter((row) => row.element_info?.op === op)
                .map(({ element_info: raw }) => {
                    const lookup = (index) =>
                        index === undefined || String(index) === '0' ? '0' : packet.data.uint64_dic[Number(index) - 1]
                    return {
                        ...raw,
                        uniqueId: lookup(raw.uniqueId),
                        tar_id: lookup(raw.tar_id),
                        buff: {
                            ...raw.buff,
                            cfg_id: [1, 10].includes(op) ? Number(lookup(raw.buff.cfg_id)) : undefined,
                            attacker_id: lookup(raw.buff.attacker_id),
                            executor_id: lookup(raw.buff.executor_id),
                        },
                    }
                }),
        )
}

test('all mapped NPC stage roots retain actual native buff roots and their child property configurations', () => {
    const { elements: profiles } = JSON.parse(
        fs.readFileSync(new URL('../configs/npc-arena-stage-buffs.json', import.meta.url), 'utf8'),
    )
    let valid = 0
    for (const row of tables.get('kibo_duel').filter((row) => row.type === 1)) {
        try {
            npcDuelEntry(tables, row.id)
        } catch {
            continue
        }
        valid++
        for (const pair of row.buffTime.split('|')) {
            const [at, id] = pair.split('#').map(Number),
                profile = profiles[id]
            assert.ok(at > 0 && at < row.time)
            assert.equal(profile.time, -1)
            assert.equal(profile.combine_type, 5)
            assert.equal(profile.apply_to, 1)
            assert.deepEqual(
                profile.children.map((child) => child.attribute_id),
                [21, 123, 24],
            )
        }
    }
    const current = tables
        .get('kibo_duel')
        .filter((r) => r.type === 1 && r.duelMode === 1 && tables.find('dungeon', r.dungeonId)?.dungeonType === 400)
    assert.equal(valid, current.length)
    assert.ok(valid >= 217, 'include all previously supported NPC stages')
})

test('the first stage starts at table120 seconds, applies actual roots to both rosters and never to trainers', () => {
    const f = fixture()
    try {
        const start = f.run().regular_started_at
        f.set(start + 119.9)
        assert.equal(elements(f.tick()).length, 0)
        f.set(start + 120)
        const packets = f.tick(),
            rows = elements(packets),
            info = packets.find((packet) => packet.id === 11800 && packet.data.in_speed_stage)
        assert.ok(info, 'Fever event and actual effect delivery must both exist')
        assert.equal(info.data.status_elapsed_time, '120000')
        assert.equal(info.data.cost_change, true, 'the earlier speed change stays active during Fever')
        assert.equal(rows.length, 16)
        assert.deepEqual(new Set(rows.map((row) => row.tar_id)), new Set(Object.keys(f.run().actors)))
        assert.ok(
            rows.every(
                (row) =>
                    row.buff.cfg_id === 520201007 &&
                    row.buff.layer === 1 &&
                    row.tar_id === row.buff.attacker_id &&
                    row.tar_id === row.buff.executor_id,
            ),
        )
        assert.equal(packets.filter((p) => p.id === 9204).length, 16)
        assert.ok(!packets.some((p) => p.id === 10706 && p.data.battle_info.some((r) => r.element_info?.op === 10)))
        assert.ok(packets.findLastIndex((p) => p.id === 9204) < packets.indexOf(info))
        assert.equal(Object.keys(f.run().in_fight).length, 2, 'do not deploy hands to apply the native field-only buff')
        f.set(start + 121)
        assert.equal(elements(f.tick()).length, 0)
    } finally {
        f.store.close()
    }
})

test('delayed ticks retain all crossed permanent roots, skip defeated actors and do not stack on later deployment', () => {
    const f = fixture()
    try {
        const dead = Object.values(f.run().actors).find((actor) => !f.run().in_fight[actor.uuid])
        f.store.transact(1, 0, (state) => {
            state.combat.entities[dead.uuid].hp = 0
        })
        f.set(f.run().regular_started_at + 241)
        const rows = elements(f.tick())
        assert.equal(rows.length, 45)
        assert.deepEqual(new Set(rows.map((row) => row.buff.cfg_id)), new Set([520201007, 520201015, 520201019]))
        assert.ok(rows.every((row) => row.tar_id !== dead.uuid))
        const hand = Object.values(f.run().actors).find(
            (actor) => actor.camp === 1 && !f.run().in_fight[actor.uuid] && actor.uuid !== dead.uuid,
        )
        assert.equal(
            rows.filter((row) => row.tar_id === hand.uuid).length,
            3,
            'native hand pause keeps stage roots for later entry',
        )
        const packets = f.call('KiboDuelArenaSummonReq', {
            pet_guid: hand.uuid,
            source_pet_guid: hand.source_guid,
            pos: f.run().positions.selfSummon.pos,
            angle: hand.angle,
        })
        assert.equal(elements(packets).length, 0)
        f.set(f.run().regular_started_at + 242)
        assert.equal(elements(f.tick()).length, 0)
    } finally {
        f.store.close()
    }
})

test('relogin starts a new challenge without prior Fever or stage roots; later roots use new identities', () => {
    const f = fixture(1002)
    try {
        f.set(f.run().regular_started_at + 185)
        const rows = elements(f.tick())
        assert.equal(rows.length, 32)
        const login = f.reenter().filter((packet) => packet.id === 11800)
        assert.deepEqual(login, [], 'current 9510 waits for the entity-ready message')
        assert.ok(!f.run().fever_sent)
        assert.equal(f.run().regular_started_at, undefined)
        assert.deepEqual(f.state().combat.elements, {})
        assert.equal(elements(f.call('StartDungeonClientOk')).length, 0)
        const loaded = f.call('MultiCampaignPlayerLoadFinish')
        assert.equal(elements(loaded).length, 0)
        const stages = loaded.filter((packet) => packet.id === 11800)
        assert.deepEqual(
            stages.map((packet) => packet.data.status),
            [1, 2, 3],
        )
        assert.ok(stages.every((packet) => !packet.data.in_speed_stage))
        f.call('KiboDuelArenaFirstConfirmReq')
        f.set(f.run().intro_until)
        f.tick()
        f.call('ControlMapAI', { control_type: 0, status: 1 })
        f.set(f.run().regular_started_at + 185)
        const next = elements(f.tick())
        assert.equal(next.length, 32)
        assert.ok(next.every((row) => !rows.some((old) => old.tar_id === row.tar_id)))
        assert.equal(elements(f.call('MultiCampaignPlayerLoadFinish')).length, 0)
        f.set(f.run().regular_started_at + 186)
        assert.equal(elements(f.tick()).length, 0)
    } finally {
        f.store.close()
    }
})

test('pause excludes wall time from buff thresholds and restores Fever with active elapsed milliseconds', () => {
    const f = fixture()
    try {
        f.set(f.run().regular_started_at + 100)
        f.call('GamePause', { operate: true, game_time: '100000' })
        f.set(f.run().pause.server_at + 200)
        assert.equal(elements(f.tick()).length, 0)
        const resumed = f.call('GamePause', { operate: false, game_time: '300000' })
        assert.ok(resumed.filter((packet) => packet.id === 11800).every((packet) => !packet.data.in_speed_stage))
        f.set(f.run().regular_started_at + 120)
        assert.equal(elements(f.tick()).length, 16)
        f.call('GamePause', { operate: true, game_time: '320000' })
        f.set(f.run().pause.server_at + 200)
        const resumed2 = f.call('GamePause', { operate: false, game_time: '520000' })
        assert.equal(resumed2.find((packet) => packet.id === 11800).data.in_speed_stage, true)
        assert.equal(resumed2.find((packet) => packet.id === 11800).data.status_elapsed_time, '120000')
        assert.equal(elements(resumed2).length, 0)
    } finally {
        f.store.close()
    }
})

test('failed root serialization rolls back all stage markers; retry remains deduplicated without immediate SQLite writes', () => {
    const f = fixture()
    try {
        f.set(f.run().regular_started_at + 120)
        const before = structuredClone(f.state().combat),
            writes = f.store.db.prepare('SELECT total_changes() AS n').get().n,
            original = f.game.packet
        f.game.packet = function (name, data, ...rest) {
            if (name === 'CSProtoElementSync' && data.add_elements?.length) throw Error('stage effect packet fault')
            return original.call(this, name, data, ...rest)
        }
        assert.throws(() => f.tick(), /stage effect packet fault/)
        f.game.packet = original
        assert.deepEqual(f.state().combat, before)
        assert.equal(elements(f.tick()).length, 16)
        assert.equal(f.store.db.prepare('SELECT total_changes() AS n').get().n, writes)
    } finally {
        f.store.close()
    }
})

test('result and early quit remove roots; a new match cannot inherit the previous stage or IDs', () => {
    for (const end of ['KiboDuelSurrender', 'MultiCampaignQuit']) {
        const f = fixture(1002)
        try {
            f.set(f.run().regular_started_at + 120)
            // A saved pre-migration duel can still own explicit op10 roots.
            const before = elements(f.tick()).map((row, i) => ({
                ...row,
                op: 10,
                uniqueId: String((126n << 56n) + BigInt(i + 1)),
            }))
            assert.equal(before.length, 16)
            f.store.transact(1, 0, (state) => {
                state.combat.npcDuel.stage_buffs = Object.fromEntries(before.map((row) => [row.uniqueId, row]))
            })
            const ended = f.call(end)
            assert.deepEqual(
                new Set(elements(ended, 2).map((row) => row.uniqueId)),
                new Set(before.map((row) => row.uniqueId)),
            )
            if (end === 'MultiCampaignQuit') continue
            const terminal = ended.filter((packet) => packet.id === 11800).map((packet) => packet.data)
            assert.deepEqual(
                terminal.map((row) => row.status),
                [5, 6, 7],
            )
            assert.ok(terminal.every((row) => row.in_speed_stage && row.cost_change && row.status_elapsed_time === '0'))
            assert.equal(
                f.run().fever_sent,
                false,
                'live effects are cleared even though the result HUD retains the flags',
            )
            assert.deepEqual(f.run().stage_buffs, {})
            const replay = f.call('MultiCampaignPlayerLoadFinish').find((p) => p.id === 11800)
            assert.equal(replay.data.status, 7)
            assert.ok(replay.data.cost_change && replay.data.in_speed_stage)
            f.set(f.run().exit_at)
            f.tick()
            f.call('MultiCampaignRestart')
            f.call('MultiCampaignPlayerLoaded')
            f.call('MultiCampaignPlayerLoadFinish')
            f.call('KiboDuelArenaFirstConfirmReq')
            f.set(f.run().intro_until)
            const opening = f.tick()
            assert.equal(elements(opening).length, 0)
            assert.equal(f.run().result_stage, undefined)
            assert.ok(opening.filter((p) => p.id === 11800).every((p) => !p.data.in_speed_stage && !p.data.cost_change))
            f.call('ControlMapAI', { control_type: 0, status: 1 })
            f.set(f.run().regular_started_at + 120)
            const after = elements(f.tick())
            assert.equal(after.length, 16)
            assert.ok(after.every((row) => !before.some((old) => old.tar_id === row.tar_id)))
        } finally {
            f.store.close()
        }
    }
})

test('client root echoes do not mint another buff, and settlement clears echoed descendants without touching unrelated effects', () => {
    const f = fixture()
    try {
        f.set(f.run().regular_started_at + 120)
        const roots = elements(f.tick()).map((row, i) => ({
            ...row,
            op: 1,
            uniqueId: String((88n << 56n) + BigInt(i + 1)),
            parentUniqueId: '0',
            verify_info: { source_type: 13, op_time: '0', source_id: '0' },
        }))
        assert.equal(roots.length, 16)
        assert.equal(new Set(roots.map((row) => row.uniqueId)).size, 16)
        assert.ok(roots.every((row) => BigInt(row.uniqueId) > 2n ** 53n && BigInt(row.uniqueId) < 2n ** 64n))
        const echo = arenaElementPacket(roots)
        echo.base_time = String(Math.round((f.run().regular_started_at + 120) * 1000))
        f.call('BattleInfoReduce', echo)
        f.call('BattleInfoReduce', echo)
        assert.deepEqual(
            new Set(Object.values(f.run().stage_buffs).map((row) => row.uniqueId)),
            new Set(roots.map((r) => r.uniqueId)),
        )
        assert.ok(roots.every((row) => f.state().combat.elements[row.uniqueId]))
        f.set(f.run().regular_started_at + 121)
        assert.equal(elements(f.tick()).length, 0)
        // Model already-reported descendants of one native injected root.
        f.store.transact(1, 0, (state) => {
            state.combat.elements['901'] = { uniqueId: '901', parentUniqueId: roots[0].uniqueId }
            state.combat.elements['902'] = { uniqueId: '902', parentUniqueId: '901' }
            state.combat.elements['903'] = { uniqueId: '903', buff: { cfg_id: 1 } }
        })
        const before = structuredClone(f.state().combat),
            original = f.game.packet
        f.game.packet = function (name, data, ...rest) {
            if (name === 'SCProtoKiboDuelArenaInfoSync' && data.status === 5)
                throw Error('settlement after-buff-cleanup fault')
            return original.call(this, name, data, ...rest)
        }
        assert.throws(() => f.call('KiboDuelSurrender'), /after-buff-cleanup fault/)
        f.game.packet = original
        assert.deepEqual(f.state().combat, before)
        const ended = f.call('KiboDuelSurrender')
        assert.equal(elements(ended, 2).length, 0, 'native roots must not receive legacy remote deletes')
        assert.deepEqual(f.run().stage_buffs, {})
        assert.ok(roots.every((row) => !f.state().combat.elements[row.uniqueId]))
        assert.equal(f.state().combat.elements['901'], undefined)
        assert.equal(f.state().combat.elements['902'], undefined)
        assert.ok(f.state().combat.elements['903'])
    } finally {
        f.store.close()
    }
})
