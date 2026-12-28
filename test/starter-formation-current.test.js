import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { achievementLedger, achievementPoints } from '../src/achievements.js'
import { grantRewards } from '../src/rewards.js'
import { createPets } from '../src/pets.js'
import { permanentPetGuid } from '../src/pet-guid.js'
import { starterFormationValue } from '../src/starter-formation-progress.js'

test('current formation counts three starter evolution families, excludes inactive and unproven actors and retains earned completion', () => {
    const name = 'starter-formation-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-starter-formation-')), 'private.sqlite')
    let f = achievementFixture(name, file),
        heroes,
        pets
    const value = () => achievementLedger(f.state()).entries[4020045]?.value ?? 0,
        terminal = () => achievementLedger(f.state()).entries[4020045]?.finishTime ?? 0
    try {
        const row = f.tables.find('achievement', 4020045)
        assert.equal(row.finishCondition, '15082')
        f.store.transact(f.session.id, 1800000000, (s) => {
            const owned = new Set(s.player.heros_info.heros.map((h) => h.conf_id)),
                choices = f.tables
                    .get('hero')
                    .filter((h) => h.isUsable === 1 && !owned.has(h.id))
                    .slice(0, 2)
            grantRewards(
                f.tables,
                s,
                choices.map((h) => ({ itemtype: 1, itemid: h.id, itemnum: 1 })),
            )
            heroes = [
                s.player.group_mgrs.find((m) => m.type === 1).groups[0].heros[0].hero_id,
                ...choices.map((h) => s.player.heros_info.heros.find((x) => x.conf_id === h.id).guid),
            ]
            // Genuine current permanent factories at an owned-roster
            // checkpoint, not simulated chapter completion or raw fake GUIDs.
            pets = [500245, 500246, 500259, 500262].map((id) => createPets(f.tables, s, id, 1)[0].guid)
        })
        const request = (indices, id = 1) => ({
            type: 1,
            id,
            infos: indices.map((p, index) => ({ hero_guid: heroes[index], pet_guid: pets[p] })),
        })
        f.call('QuickChangeGroupInfo', request([0, 2, 3], 2))
        assert(value() < 3, 'inactive preset and inventory do not complete the active roster goal')
        assert.equal(terminal(), 0)
        f.call('QuickChangeGroupInfo', request([0, 1, 2]))
        assert.equal(value(), 2, 'two distinct evolved pets from one starter family still count once')
        assert.equal(terminal(), 0)
        const before = f.state(),
            sql = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            encode = f.protocol.encode,
            entry = f.protocol.byName.get('CSProtoAchievementSync')
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === entry.rsp) throw Error('starter-formation-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('QuickChangeGroupInfo', request([0, 2, 3])), /starter-formation-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                sql,
            )
        } finally {
            f.protocol.encode = encode
        }
        const points = achievementPoints(f.tables, f.state()),
            packets = f.call('QuickChangeGroupInfo', request([0, 2, 3])),
            sync = packets.find((p) => p.id === entry.id),
            wire = f.protocol.decode(entry.rsp, sync.payload).achievements.find((a) => a.id === row.id)
        assert.deepEqual(wire.count, [3])
        assert(value() === 3 && terminal() > 0)
        const diagnostic = structuredClone(f.state()),
            original = structuredClone(diagnostic),
            pet = diagnostic.pets.find((p) => p.guid === pets[3])
        pet.trial = true
        assert.equal(starterFormationValue(f.tables, diagnostic, [15082]), 2)
        const foreign = structuredClone(original),
            target = foreign.pets.find((p) => p.guid === pets[3]),
            foreignId = permanentPetGuid(foreign.player.basic_info.id + 1, 7)
        target.guid = foreignId
        foreign.player.heros_info.heros.find((h) => h.guid === heroes[2]).pet_id = foreignId
        foreign.player.group_mgrs.find((m) => m.type === 1).groups.find((g) => g.id === 1).heros[2].pet_id = foreignId
        assert.equal(starterFormationValue(f.tables, foreign, [15082]), 2)
        const unbound = structuredClone(original)
        unbound.pets.find((p) => p.guid === pets[3]).hero_id = '0'
        assert.equal(starterFormationValue(f.tables, unbound, [15082]), 2)
        assert.deepEqual(original, f.state(), 'diagnostic queries do not mutate the live private state')
        f.call('AchievementReward', { u32: row.id })
        f.call('AchievementReward', { u32: row.id })
        assert.equal(achievementPoints(f.tables, f.state()), points + row.achPoint)
        const saved = structuredClone(achievementLedger(f.state()).entries[row.id])
        f.call('QuickChangeGroupInfo', request([0]))
        assert.deepEqual(achievementLedger(f.state()).entries[row.id], saved)
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(achievementLedger(f.state()).entries[row.id], saved)
    } finally {
        f.store.close()
    }
})
