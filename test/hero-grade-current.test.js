import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { nextHeroGrade, heroGradeEffects } from '../src/hero-grade.js'

function elements(f, packets) {
    return packets
        .filter((p) => p.id === 10706)
        .flatMap((p) => {
            const raw = f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
                dictionary = raw.uint64_dic,
                value = (v) => (BigInt(v ?? '0') === 0n ? '0' : dictionary[Number(v) - 1])
            return raw.battle_info.map(({ element_info: row }) => ({
                ...row,
                tar_id: value(row.tar_id),
                uniqueId: value(row.uniqueId),
                buff: {
                    ...row.buff,
                    cfg_id: row.op === 10 ? Number(value(row.buff.cfg_id)) : row.buff.cfg_id,
                    executor_id: value(row.buff.executor_id),
                    attacker_id: value(row.buff.attacker_id),
                },
            }))
        })
}

test('current 103002 grade-up initializes new authored roots and replaces only their issued UIDs without ACK or partial codec writes', () => {
    const f = petModelFixture('hero-grade-current'),
        request = (id) => f.call('RequestHeroElement', { u64s: [id] })
    try {
        f.call('GMCommand', modelCommand('give', [1, 103002, 1]))
        const id = f.state().player.heros_info.heros.find((h) => h.conf_id === 103002).guid,
            hero = () => f.state().player.heros_info.heros.find((h) => h.guid === id)
        assert.equal(hero().hero_grade, 0)
        assert.equal(elements(f, request(id)).length, 0)
        const next = nextHeroGrade(f.tables, hero())
        for (const [item, count] of next.costs) f.call('GMCommand', modelCommand('give', [3, item, count]))
        const upgraded = f.call('GradeUpHero', { u64: id }),
            syncEntry = f.protocol.byName.get('CSProtoSyncPlayerData'),
            gradeEntry = f.protocol.byName.get('CSProtoGradeUpHero'),
            syncIndex = upgraded.findIndex(
                (p) =>
                    p.id === syncEntry.id &&
                    f.protocol.decode(syncEntry.rsp, p.payload).heros_info?.heros.some((row) => row.guid === id),
            ),
            replyIndex = upgraded.findIndex((p) => p.id === gradeEntry.id)
        assert.equal(gradeEntry.id, 6055, 'the current grade-detail button uses ReqGradeUpHero, not retained6008')
        assert(syncIndex >= 0 && replyIndex > syncIndex, 'current hero data precedes the successful grade reply')
        const synced = f.protocol
            .decode(syncEntry.rsp, upgraded[syncIndex].payload)
            .heros_info.heros.find((row) => row.guid === id)
        assert(synced)
        // Current HeroData.Populate06029d6c gates the grade change/event117
        // on ShouldSerializeHeroStar, including a present zero value. That
        // event makes the live HeroEntity request11904; the UI ACK alone does not.
        assert(Object.hasOwn(synced, 'hero_star'), 'zero star must remain explicitly present on the wire')
        assert.equal(synced.hero_star, 0)
        assert(Object.hasOwn(synced, 'hero_grade'))
        assert.equal(synced.hero_grade, 1)
        assert.equal(hero().hero_grade, 1)
        const expected = heroGradeEffects(hero()).elements
        assert(expected.includes(103002453), 'current first-grade effect was absent from the old resource catalogue')
        const before = structuredClone(f.state()),
            packet = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'SCProtoBattleInfoReduceNtf') throw Error('current-grade-codec')
                return packet.call(this, name, ...args)
            }
            assert.throws(() => request(id), /current-grade-codec/)
            assert.deepEqual(f.state(), before)
        } finally {
            f.game.packet = packet
        }
        const first = request(id),
            roots = elements(f, first)
        assert(!first.some((p) => p.id === 11904), 'current11904 has no ACK')
        assert(
            first.some((p) => p.id === 11113),
            'generic unrelated element replay remains',
        )
        assert.deepEqual(
            roots.map((row) => row.buff.cfg_id),
            expected,
        )
        assert(
            roots.every(
                (row) =>
                    row.op === 10 && row.tar_id === id && row.buff.executor_id === id && row.buff.attacker_id === id,
            ),
        )
        assert(roots.every((row) => BigInt(row.uniqueId) > BigInt(Number.MAX_SAFE_INTEGER)))
        const issued = structuredClone(f.state().combat.hero_grade_elements.heroes[id]),
            sequence = f.state().heroGradeElementSequence
        f.store.transact(f.session.id, 0, (s) => {
            // An observed, unrelated source may share a configuration. Its UID
            // is not ours to retire on the hero's next initialization request.
            s.combat.elements['12345'] = {
                op: 1,
                uniqueId: '12345',
                tar_id: id,
                buff: { cfg_id: expected[0] },
                verify_info: { source_type: 1 },
            }
        })
        const again = elements(f, request(id))
        assert.deepEqual(
            again.filter((row) => row.op === 2).map((row) => row.uniqueId),
            roots.map((row) => row.uniqueId),
        )
        assert.deepEqual(
            again.filter((row) => row.op === 10).map((row) => row.uniqueId),
            roots.map((row) => row.uniqueId),
        )
        assert.equal(f.state().heroGradeElementSequence, sequence)
        assert.deepEqual(f.state().combat.hero_grade_elements.heroes[id], issued)
        assert(f.state().combat.elements['12345'])
        assert.deepEqual(f.state().player.heros_info.heros, before.player.heros_info.heros)
    } finally {
        f.store.close()
    }
})
