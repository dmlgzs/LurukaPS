import test from 'node:test'
import assert from 'node:assert/strict'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { queryDraft } from '../src/query-draft.js'
import { readDraftField } from '../src/dirty-rows.js'
import { syncCurrencyMirrors, syncLinkPower, initialLinkPower, playerLevelLinkPower } from '../src/currency.js'
import { ErrorCode } from '../src/error-codes.js'

test('currency sync keeps unchanged player and home borrowed but sees retained level and technology edits', () => {
    const tables = new Tables(configuration().tables),
        balance = (level) => String(BigInt(initialLinkPower(tables)) + BigInt(playerLevelLinkPower(tables, level))),
        base = {
            player: {
                basic_info: { lv: 20, diamond: 12, gold: 34 },
                attr_infos: {
                    attrs: [
                        { attr_id: 1, attr_val: '12' },
                        { attr_id: 2, attr_val: '34' },
                        { attr_id: 22, attr_val: balance(20) },
                    ],
                },
            },
            home: { technology: { levels: {} } },
        }
    syncLinkPower(tables, base)
    const saved = structuredClone(base),
        draft = queryDraft(base, false, true),
        state = draft.state
    assert.equal(syncLinkPower(tables, state), false)
    assert.equal(draft.borrowed('player'), true, 'unchanged link power must not open the player editor')
    assert.equal(syncCurrencyMirrors(state.player), false)
    // Access to state.player above explicitly opens its shell; its two large
    // fields must still be borrowed after read-only mirroring.
    const player = state.player
    assert.equal(draft.borrowed('home'), true, 'reading learned technology must not detach home')
    assert.equal(readDraftField(state, 'player').basic_info, base.player.basic_info)
    assert.equal(readDraftField(state, 'player').attr_infos, base.player.attr_infos)
    assert.equal(syncLinkPower(tables, state), false)
    assert.equal(syncCurrencyMirrors(player), false)
    const basic = player.basic_info
    basic.gold = 100
    assert.equal(syncCurrencyMirrors(player), true)
    assert.equal(player.attr_infos.attrs.find((row) => row.attr_id === 2).attr_val, '100')
    assert.equal(draft.borrowed('home'), true)
    basic.lv = 21
    assert.equal(syncLinkPower(tables, state), true, 'retained mutable references remain visible on the next check')
    assert.equal(player.attr_infos.attrs.find((row) => row.attr_id === 22).attr_val, balance(21))
    const technology = tables.get('home_technology').find((row) => {
        const index = String(row.buffId).split('|').indexOf('5024')
        return row.level === 1 && index >= 0 && Number(String(row.buffParams).split('|')[index]) > 0
    })
    assert(technology)
    const ids = String(technology.buffId).split('|'),
        params = String(technology.buffParams).split('|'),
        amount = ids.reduce((total, id, index) => total + (id === '5024' ? Number(params[index]) : 0), 0)
    state.home.technology.levels[technology.type] = { level: technology.level }
    assert.equal(syncLinkPower(tables, state), true)
    assert.equal(state.linkPowerLedger.technologyTotal, String(amount))
    assert.equal(
        player.attr_infos.attrs.find((row) => row.attr_id === 22).attr_val,
        String(BigInt(balance(21)) + BigInt(amount)),
    )
    assert.equal(syncLinkPower(tables, state), false)
    const attrs = player.attr_infos.attrs
    attrs.push({ attr_id: 22, attr_val: '0' })
    assert.throws(
        () => syncLinkPower(tables, state),
        (error) => error.code === ErrorCode.GameConfig,
    )
    attrs.pop()
    basic.gold = -1
    assert.throws(
        () => syncCurrencyMirrors(player),
        (error) => error.code === ErrorCode.InvalidLogic,
    )
    assert.equal(
        syncCurrencyMirrors({
            get basic_info() {
                assert.fail('missing resource attributes must return before reading basic info')
            },
        }),
        false,
    )
    assert.deepEqual(base, saved, 'reads and writes must never leak into the published source')
})
