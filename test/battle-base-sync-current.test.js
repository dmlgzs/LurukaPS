import test from 'node:test'
import assert from 'node:assert/strict'
import { ornamentFixture } from './helpers/ornament-fixture.js'
import { refreshBattleState, syncBattle, heroModules } from '../src/battle.js'
import { queryDraft } from '../src/query-draft.js'
import { journeyValue } from '../src/journey.js'
import { journeySoulWearValue } from '../src/journey-soul-wear.js'

test(
    'battle publishing shares immutable base rows without changing private actor modules or vitals',
    { timeout: 60000 },
    () => {
        const f = ornamentFixture('battle-base-sync', { layoutVersion: 5 })
        try {
            const state = structuredClone(f.state()),
                hero = state.player.heros_info.heros[0],
                other = structuredClone(hero)
            hero.rune_ids = []
            other.rune_ids = []
            other.guid = String(BigInt(hero.guid) + 1000n)
            state.player.heros_info.heros.push(other)
            const compare = () => {
                const full = structuredClone(state),
                    actual = structuredClone(state),
                    expected = refreshBattleState(f.tables, full),
                    packets = []
                syncBattle({ state: actual, tables: f.tables, push: (name, data) => packets.push({ name, data }) })
                const attributes = packets.find((p) => p.name === 'CSProtoHeroAttrInfoSync').data.heros
                assert.deepEqual(
                    attributes.filter((r) => r.type === 1 || r.type === 5),
                    expected,
                )
                assert.deepEqual(actual, full, 'life limits, damage and medicine normalization are unchanged')
                return attributes
            }
            const rows = compare(),
                first = rows.find((row) => row.hero_guid === hero.guid),
                second = rows.find((row) => row.hero_guid === other.guid),
                base = (row) => row.modules[0].sub_modules[0].attrs.attrs
            assert.equal(base(first), base(second), 'equal pure templates share immutable values')
            assert(Object.isFrozen(base(first)))
            assert(Object.isFrozen(base(first)[0]))
            assert.throws(() => {
                base(first)[0].attr_val = '-1'
            }, TypeError)
            assert.notEqual(first.modules, second.modules)
            first.modules[1].sub_modules[0].skills.skills.push({ skill_id: 1 })
            assert(!second.modules[1].sub_modules[0].skills.skills.some((s) => s.skill_id === 1))
            hero.hero_lv++
            const changed = compare().find((row) => row.hero_guid === hero.guid)
            assert.notEqual(base(changed), base(first), 'growth input changes invalidate the existing template cache')
            hero.rune_ids = [1]
            compare()
            const draft = queryDraft(state, true, true),
                player = draft.state.player,
                source = state.player.soulessence_infos,
                borrowed = () => Object.hasOwn(Object.getOwnPropertyDescriptor(player, 'soulessence_infos'), 'get')
            assert(borrowed())
            heroModules(f.tables, draft.state, hero, true)
            journeyValue(f.tables, draft.state, { tokens: [13006, 0, 1], supported: true })
            journeySoulWearValue(f.tables, draft.state, [12235, 2, 1])
            assert(borrowed(), 'attribute and journey readers do not open the soul write barrier')
            player.soulessence_infos.soulessences = []
            assert(!borrowed(), 'a later real write still owns its branch')
            assert.equal(state.player.soulessence_infos, source)
        } finally {
            f.store.close()
        }
    },
)
