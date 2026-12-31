import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'
import { abyssHeroGuid } from '../src/abyss-roster.js'
import { activeAbyssRotation } from '../src/abyss-rotation.js'

test('11450 import replaces an earlier snapshot and remaps previous teams without granting new clears', (t) => {
    const f = petModelFixture('abyss-import-fixture')
    t.after(() => f.store.close())
    const { game, tables, protocol, store } = f
    const season = activeAbyssRotation(tables, game.clock())
    const [first, second] = season.level.split('|').map(Number)
    const previous = tables.get('abbys_time').find((x) => x.id !== season.id)
    const rooms = tables
        .find('abbys_level', Number(previous.level.split('|')[0]))
        .dungeonId.split('|')
        .map(Number)
    const player = f.state().player
    const original = player.heros_info.heros[0].guid
    const copied = abyssHeroGuid(original)
    const team = rooms.map((dungeon_id, i) => ({
        dungeon_id,
        control: i ? '0' : copied,
        buff_id: 99,
        win: true,
        heros: [0, 1, 2].map((index) => ({
            index,
            hero: { hero_guid: !i && !index ? copied : '0', pet_guid: '0' },
        })),
    }))
    const frames = f.entryPackets.filter((p) => p.id !== 11450)
    frames.push(
        game.packet(11450, {
            rotation_id: season.id,
            rotation_mode_info: [{ cur_level: second, passed: true, star_num: 3 }],
        }),
        game.packet(11450, {
            rotation_id: season.id,
            rotation_mode_info: [
                { cur_level: first, passed: true, star_num: 3, inherited: true, pass_level_reward_flag: true },
            ],
            last_rotation_heros: team,
            inherit_notify_flag: true,
            rotation_remind_mail_sent_rotation_id: season.id,
        }),
    )
    // Give the source hero a running number unlike the local configuration ID.
    const source = String((1n << 56n) | (219n << 32n) | BigInt(f.session.id))
    const text = officialCapture(protocol, frames)
        .join('\n')
        .replaceAll(copied, abyssHeroGuid(source))
        .replaceAll(original, source)
    const capture = readCapture(protocol, text)
    const openId = 'abyss-import-copy'
    const { state, uid } = captureState({ tables, game, capture, openId, now: game.clock() })
    const session = {}
    store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const packets = f.call('EnterGame', { open_id: openId }, session)
    const read = (packets) => protocol.decode(protocol.byId.get(11450).rsp, packets.find((p) => p.id === 11450).payload)
    const info = read(packets)
    const local = store.load(session.id).state
    const hero = local.player.heros_info.heros.find((h) => h.conf_id === player.heros_info.heros[0].conf_id)
    assert.equal(info.last_rotation_heros[0].control, hero.guid)
    assert.equal(info.last_rotation_heros[0].heros[0].hero.hero_guid, hero.guid)
    assert.equal(info.last_rotation_heros[0].buff_id, 0)
    assert.equal(info.last_rotation_heros[0].win, false)
    assert.equal(info.inherit_notify_flag, true)
    assert.equal(info.rotation_remind_mail_sent_rotation_id, season.id)
    assert.equal(info.rotation_mode_info.find((x) => x.cur_level === first).pass_level_reward_flag, true)
    assert.equal(info.rotation_mode_info.find((x) => x.cur_level === second).passed, false)
    assert(!local.abyssRun)
    assert.equal(read(f.call('AbyssGlobalView', { clear_inherit_flag: true }, session)).inherit_notify_flag, false)
})
