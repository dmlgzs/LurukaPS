import assert from 'node:assert/strict'

export function assertDungeonCooldownReset(
    protocol,
    packets,
    actorIds,
    tables,
    requestName = 'CSProtoEnterEntrust',
    { suspended = false } = {},
) {
    const decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        attributes = packets.filter((p) => p.id === 10006).flatMap((p) => decode(p).heros),
        entryIndex = packets.findIndex((p) => p.id === 9103 && [49, 256].includes(decode(p).cmd)),
        before = packets.slice(0, entryIndex),
        after = packets.slice(entryIndex + 1),
        resets = packets.filter((p) => p.id === 10800).map(decode),
        logic = new Map(tables.get('skillsub_logic').map((row) => [row.skillId, row]))
    assert(entryIndex >= 0)
    const mapId = decode(packets[entryIndex]).map_id
    if (tables.find('world_city', mapId).type === 2) {
        assert(before.some((p) => p.id === 9505 && decode(p).cur_scene_id === mapId))
        assert(!after.some((p) => p.id === 9505), 'fresh admission cannot reopen HUD through1020 during loading')
    }
    const ackIndex = packets.findIndex((p) => p.id === protocol.byName.get(requestName).id),
        firstCDIndex = packets.findIndex((p) => p.id === 10800)
    assert(
        ackIndex >= 0 && ackIndex < firstCDIndex && ackIndex < entryIndex,
        'admission ACK releases the network mask before snapshots and CutWorld',
    )
    for (const phase of [before, after]) {
        const rows = phase.filter((p) => p.id === 10800).map(decode)
        assert.deepEqual(new Set(rows.map((row) => row.guid)), new Set(actorIds))
        assert.equal(rows.length, new Set(actorIds).size, 'one cooldown snapshot per active actor in each entry phase')
    }
    for (const row of resets) {
        const actor = attributes.find((a) => a.hero_guid === row.guid),
            expected = new Set(
                actor.modules.flatMap((module) =>
                    module.sub_modules.flatMap((sub) => (sub.skills?.skills ?? []).map((skill) => skill.skill_id)),
                ),
            )
        assert.deepEqual(new Set(row.skill_info.map((skill) => skill.skill_id)), expected)
        assert.equal(row.skill_info.length, expected.size, 'deduplicate skills shared by modules')
        assert.equal(row.force_flush, false)
        for (const skill of row.skill_info) {
            assert.equal(skill.cd, 0)
            assert.equal(
                skill.segment,
                logic.get(skill.skill_id).coolDownCount,
                'restore configured charge count, not zero',
            )
            for (const key of ['begin_time', 'cd_time_p', 'self_cd', 'public_cd', 'gcd']) assert.equal(skill[key], '0')
        }
    }
    assert(
        before.some((p) => p.id === 10006),
        'prepare actor attributes before CutWorld',
    )
    assert(!after.some((p) => p.id === 10006), 'do not refresh actor modules after CutWorld during admission')
    const profileIndex = before.findLastIndex((p) => p.id === 5008 && decode(p).heros_info),
        lastPreparedCD = before.findLastIndex((p) => p.id === 10800)
    assert(profileIndex > lastPreparedCD, 'prime HeroManager records after prepared vitals and before CutWorld')
    const profile = decode(before[profileIndex]).heros_info,
        heroIds = new Set(
            after
                .filter((p) => p.id === 10009)
                .flatMap((p) => decode(p).infos)
                .filter((row) => row.reason === 4)
                .map((row) => row.uuid),
        )
    assert.deepEqual(new Set(profile.heros.map((row) => row.guid)), heroIds)
    assert.deepEqual(new Set(profile.battle_infos.map((row) => row.hero_id)), heroIds)
    for (const row of profile.battle_infos) {
        const destination = after
            .filter((p) => p.id === 10009)
            .flatMap((p) => decode(p).infos)
            .find((info) => info.uuid === row.hero_id && info.reason === 4)
        assert.equal(row.hp, destination.hp)
        const source = before
            .filter((p) => p.id === 10009)
            .flatMap((p) => decode(p).infos)
            .find((info) => info.uuid === row.hero_id)
        assert.equal(row.sp, source.sp)
        assert.equal(destination.sp, suspended ? 0 : row.sp)
        assert.equal(row.alive_state, destination.alive_state)
    }
    assert(
        resets.some((row) => row.skill_info.some((skill) => skill.segment > 0)),
        'actual dash charge fixture is exercised',
    )
    for (let i = 0; i < before.length; i++) {
        if (before[i].id !== 10800) continue
        const cd = decode(before[i]),
            next = before[i + 1]
        assert.equal(next.id, 10009, 'pre-entry vitals follow each actor cooldown')
        assert.equal(decode(next).infos.length, 1)
        assert.equal(decode(next).infos[0].uuid, cd.guid)
        assert.equal(decode(next).infos[0].reason, 0)
    }
    const lastCD = after.findLastIndex((p) => p.id === 10800),
        destination = after.findIndex((p, i) => i > lastCD && p.id === 10009)
    assert(destination > lastCD, 'destination vitals follow the full cooldown list before loading ack')
}
