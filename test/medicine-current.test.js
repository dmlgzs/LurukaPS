import test from 'node:test'
import assert from 'node:assert/strict'
import { medicineFixture } from './medicine-fixture.js'
import { heroBattleLimits, heroModules } from '../src/battle.js'
import { ErrorCode } from '../src/error-codes.js'

test('current revival medicine validates its actual formula, then charges once and waits for native10721 while preserving SP', () => {
    const f = medicineFixture('medicine-current-source')
    try {
        const id = f.heroes[0],
            use = () => f.call('UseItem', { itemid: 2020001, num: 1, args: [id] }),
            stock = (s) =>
                s.player.sbag_infos.items
                    .filter((row) => row.itemid === 2020001)
                    .reduce((n, row) => n + row.itemnum, 0),
            formulae = f.tables.get('element_formula'),
            snapshot = () => ({
                state: structuredClone(f.state()),
                sequence: f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            }),
            replaceFormulae = (rows) => {
                f.tables.cache.set('element_formula', rows)
                f.tables.indices.delete('element_formula')
            }
        f.dead(id)
        const before = snapshot()
        replaceFormulae(formulae.map((row) => (row.id === 108 ? { ...row, functionOutput: 'target.MAXHP[0]/2' } : row)))
        assert.throws(use, (e) => e.code === ErrorCode.GameConfig)
        assert.deepEqual(snapshot(), before, 'referenced formula change cannot spend or issue an effect')
        // Formatting-only changes preserve the same supported expression;
        // genuine math changes above still fail before any cost/issuance.
        replaceFormulae(
            formulae.map((row) =>
                row.id === 108 ? { ...row, functionOutput: ' ( target.MAXHP[0] * A ) / 10000 ' } : row,
            ),
        )
        const accepted = use(),
            s = f.state(),
            effect = f.buffs(accepted).flatMap((row) => row.update_buffs ?? [])[0]
        assert.equal(stock(s), stock(before.state) - 1)
        assert.equal(effect.target_id, id)
        assert.equal(effect.buff_id, 7001)
        assert.deepEqual(
            f.cds(accepted).flatMap((row) => row.infos),
            [{ type: 19, cd_expire: f.now() + 1800 }],
        )
        assert.equal(s.player.heros_info.battle_infos.find((row) => row.hero_id === id).hp, 0)
        const hero = s.player.heros_info.heros.find((row) => row.guid === id),
            max = heroBattleLimits(heroModules(f.tables, s, hero)).hp
        f.call('ReviveHero', { hero_uuid: id, revive_val: max })
        const revived = f.state().player.heros_info.battle_infos.find((row) => row.hero_id === id)
        assert.equal(revived.hp, max)
        assert.equal(revived.sp, 7)
        const done = snapshot()
        assert.throws(use, (e) => e.code === ErrorCode.MedicineRequireCoolDown)
        assert.deepEqual(snapshot(), done)
    } finally {
        f.store.close()
    }
})
