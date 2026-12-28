import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { combatState } from '../src/combat-state.js'
import { ErrorCode } from '../src/error-codes.js'

// Encode the real10705 request dictionary, keeping raw row positions intact.
function report(elements) {
    const dictionary = [],
        indices = new Map(),
        index = (value) => {
            const id = String(value)
            if (id === '0') return '0'
            if (!indices.has(id)) {
                dictionary.push(id)
                indices.set(id, String(dictionary.length))
            }
            return indices.get(id)
        }
    const rows = elements.map((value) => {
        const row = structuredClone(value)
        if (row.hurt_info) {
            for (const k of ['from_id', 'tar_id']) row.hurt_info[k] = index(row.hurt_info[k])
            return row
        }
        const e = row.element_info
        for (const k of ['tar_id', 'uniqueId', 'parentUniqueId']) if (e[k] !== undefined) e[k] = index(e[k])
        for (const k of ['attacker_id', 'executor_id', 'source_id', 'creator_id'])
            if (e.buff?.[k] !== undefined) e.buff[k] = index(e.buff[k])
        if ([1, 7, 10].includes(e.op) && e.buff?.cfg_id !== undefined) e.buff.cfg_id = Number(index(e.buff.cfg_id))
        return row
    })
    return { uint64_dic: dictionary, battle_info: rows, base_time: '1800000000000' }
}
const remove = (target, uniqueId, creator = '0') => ({
    element_info: {
        op: 2,
        tar_id: target,
        uniqueId,
        buff: { executor_id: target, creator_id: creator },
    },
})
function prepare(name, value = 248) {
    const f = permanentFixture(name)
    f.unlock()
    f.start()
    f.store.transact(f.session.id, 0, (s) => {
        grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 1 }])
    })
    f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
    f.atTrial(1, value)
    f.call('GetTrialGroup', { u32: 60001 })
    return f
}
const snapshot = (f) => ({
    state: structuredClone(f.state()),
    pending: structuredClone([...f.store.pending]),
    sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
})

test('10705 mixed permanent cleanup and preview target-local deletes preserve normal row indexes and actor boundaries', () => {
    const f = prepare('cult-preview-mixed-cleanup')
    try {
        const before = f.state(),
            roster = before.cultTrialPreparation,
            preview = roster.heroes[0].guid,
            player = ((24n << 56n) | BigInt(f.session.id)).toString(),
            pet = before.pets[0].guid,
            owned = before.player.heros_info.heros.find((h) => h.type === 1).guid
        f.store.transact(f.session.id, 0, (s) => {
            const battle = combatState(s, 1800000000)
            battle.elements['9001'] = { op: 1, tar_id: player, uniqueId: '9001', buff: { creator_id: pet } }
            battle.elements['9002'] = { op: 1, tar_id: pet, uniqueId: '9002', buff: { creator_id: pet } }
            battle.elements['9003'] = { op: 1, tar_id: owned, uniqueId: '9003', buff: { creator_id: owned } }
        })
        const request = report([
            remove(player, '9001', pet),
            remove(preview, '9010'), // Native BroadcastBuffOpeDel omits creator/config.
            { hurt_info: { from_id: owned, tar_id: owned, hp_change: 0, dmg_inc_id: 77 } },
            remove(pet, '9002', pet),
            remove(roster.pets[0].guid, '9011', pet),
        ])
        const frames = f.call('BattleInfoReduce', request),
            after = f.state()
        assert.equal(after.combat.elements['9001'], undefined)
        assert.equal(after.combat.elements['9002'], undefined)
        assert(after.combat.elements['9003'], 'unrelated permanent effects are not cleared')
        assert.equal(after.combat.elements['9010'], undefined, 'preview cleanup is not imported into combat')
        assert.equal(after.cultTrial, undefined)
        assert.deepEqual(after.player, before.player)
        assert.deepEqual(after.pets, before.pets)
        const hurt = frames
            .filter((p) => p.id === 10706)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(10706).rsp, p.payload).battle_info)
            .find((row) => row.hurt_info?.dmg_inc_id === 77)?.hurt_info
        assert(hurt, 'the ordinary row is processed instead of swallowed by the preview')
        assert.equal(hurt.tar_id, request.battle_info[2].hurt_info.tar_id, 'raw packet/dictionary indexes stay aligned')
        const frozen = snapshot(f)
        assert.throws(
            () => f.call('BattleInfoReduce', report([remove(preview, '9010'), remove(pet, '9003', pet)])),
            /Element belongs to another combat target/,
        )
        assert.deepEqual(snapshot(f), frozen)
        assert.throws(
            () =>
                f.call(
                    'BattleInfoReduce',
                    report([remove(owned, '9003'), { hurt_info: { from_id: preview, tar_id: owned, hp_change: -1 } }]),
                ),
            { code: ErrorCode.InvalidArgument },
        )
        assert.deepEqual(snapshot(f), frozen, 'invalid preview damage rolls back the entire mixed batch')
    } finally {
        f.store.close()
    }
})

test('10705 retired roster deletes and player layer-before-add/ability initialization remain preview-only without permanent mutations', () => {
    const f = prepare('cult-preview-replacement-cleanup', 90)
    try {
        const old = f.state().cultTrialPreparation
        f.atTrial(1, 248)
        f.call('GetTrialGroup', { u32: 60001 })
        const before = f.state(),
            roster = before.cultTrialPreparation,
            active = new Set([...roster.heroes, ...roster.pets].map((a) => a.guid)),
            retired = [...old.heroes, ...old.pets].filter((a) => !active.has(a.guid)).map((a) => a.guid),
            player = ((24n << 56n) | BigInt(f.session.id)).toString(),
            buff = (id) => ({
                cfg_id: id,
                attacker_id: player,
                executor_id: player,
                source_id: player,
                creator_id: player,
                from_type: 1,
                from_params: 0,
                layer: 1,
            })
        assert(retired.length > 0)
        assert(
            retired.every((id) => before.retiredTrialActors.includes(id)),
            'real roster producer retired the old identities',
        )
        assert(before.cultAbilityElements.elements.some((e) => e.element_conf_id === 16001023))
        const request = report([
            ...retired.map((id, i) => remove(id, String(9100 + i))),
            { element_info: { op: 3, tar_id: player, uniqueId: '9200', buff: { creator_id: player } } },
            { element_info: { op: 1, tar_id: player, uniqueId: '9200', buff: buff(16001023) } },
            { element_info: { op: 3, tar_id: player, uniqueId: '0', buff: { creator_id: player } } },
            {
                element_info: {
                    op: 1,
                    tar_id: player,
                    uniqueId: '9201',
                    parentUniqueId: '9200',
                    buff: buff(16001128),
                    verify_info: { source_type: 2, source_id: '16001023' },
                },
            },
            remove(roster.heroes[0].guid, '9300'),
        ])
        f.call('BattleInfoReduce', request)
        const after = f.state(),
            gameplay = (battle) => ({
                elements: battle.elements,
                entities: battle.entities,
                skills: battle.skills,
                reports: battle.report_count,
            })
        assert.deepEqual(gameplay(after.combat), gameplay(before.combat))
        assert.deepEqual(after.player, before.player)
        assert.deepEqual(after.pets, before.pets)
        assert.equal(after.cultTrialPreparation.ability_origins['9201'].root, 16001023)
        f.call('BattleInfoReduce', report([remove(player, '9201'), remove(player, '9200')]))
        assert.equal(f.state().cultTrialPreparation.ability_origins['9200'], undefined)
        const invalid = report([
            {
                element_info: {
                    op: 1,
                    tar_id: roster.heroes[0].guid,
                    uniqueId: '9400',
                    buff: {
                        cfg_id: 16001999,
                        attacker_id: player,
                        executor_id: roster.heroes[0].guid,
                        source_id: player,
                        creator_id: player,
                        from_type: 1,
                        from_params: 0,
                    },
                },
            },
        ])
        const frozen = snapshot(f)
        assert.throws(() => f.call('BattleInfoReduce', invalid), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(snapshot(f), frozen, 'unissued preview roots still cannot grant effects')
    } finally {
        f.store.close()
    }
})
