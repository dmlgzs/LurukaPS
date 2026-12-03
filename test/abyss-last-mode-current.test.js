import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { configTime } from '../src/shops.js'

test('current abyss remembers an accepted entry mode, synchronizes it and retains trusted legacy active-run context', () => {
    const f = petModelFixture('abyss-last-mode-current')
    try {
        const season = f.tables.get('abbys_time')[0],
            now = configTime(season.startTime) + 60
        f.game.clock = () => now
        f.store.transact(f.session.id, 0, (state) => {
            // Entry qualification and unordered old progress, not simulated
            // victories. Neither the highest mode nor stars reveal recency.
            state.tasks = []
            state.taskRecords = [{ task_id: 107016, count: 1 }]
            Object.assign(state.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
            state.abyss = { modes: { 2: { levels: { 20001: { passed: true, star_num: 0 } } } } }
            new SystemUnlocks(f.tables).prepare(state)
        })
        const packet = (packets, name) => {
                const entry = f.protocol.byName.get(name),
                    result = packets.find((row) => row.id === entry.id)
                assert(result, name + ' packet is required')
                return f.protocol.decode(entry.rsp, result.payload)
            },
            query = () => packet(f.call('AbyssData'), 'CSProtoAbyssData'),
            level = f.tables.find('abbys_level', 10001),
            hero = f.state().player.heros_info.heros.find((row) => !row.trail),
            request = {
                mode: level.mode,
                abyss_level: level.id,
                challenge_list: level.dungeonId.split('|').map((id) => ({
                    dungeon_id: Number(id),
                    control: hero.guid,
                    heros: [0, 1, 2].map((index) => ({
                        index,
                        hero: { hero_guid: index === 0 ? hero.guid : '0', pet_guid: '0' },
                    })),
                })),
            }
        assert.equal(query().last_challenge_mode ?? 0, 0)
        assert.equal(f.state().abyss.lastChallengeMode, undefined, 'query must not invent historical challenge order')
        const before = f.state(),
            encode = f.protocol.encode
        f.protocol.encode = function (name, ...args) {
            if (name.replace(/^cs\./, '') === 'SCAbyssData') throw Error('injected abyss mode sync failure')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => f.call('AbyssChallenge', request), /abyss mode sync failure/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'failed synchronization must not commit a run, mode or formation')
        assert.equal(f.state().abyss.lastChallengeMode, undefined)
        const entered = f.call('AbyssChallenge', request)
        assert.equal(query().last_challenge_mode, 1, 'accepted entry must replace the initial direct-entry0')
        assert.equal(packet(entered, 'SCProtoAbyssData').last_challenge_mode, 1)
        const syncId = f.protocol.byName.get('SCProtoAbyssData').id,
            responseId = f.protocol.byName.get('CSProtoAbyssChallenge').id
        assert(entered.findIndex((p) => p.id === syncId) < entered.findIndex((p) => p.id === responseId))
        assert.equal(f.state().abyss.lastChallengeMode, 1)
        assert.deepEqual(f.state().abyss.modes[2], before.abyss.modes[2])
        f.call('AbyssChallengeQuit')
        assert.equal(query().last_challenge_mode, 1, 'quit must preserve the last accepted challenge mode')
        f.call('AbyssChallenge', request)
        f.store.transact(f.session.id, 0, (state) => {
            // Current trusted active run saved before this field was added.
            delete state.abyss.lastChallengeMode
        })
        assert.equal(query().last_challenge_mode, 1)
        assert.equal(f.state().abyss.lastChallengeMode, undefined, 'read-only fallback must not rewrite the old save')
        f.call('AbyssChallengeQuit')
        assert.equal(f.state().abyss.lastChallengeMode, 1, 'retiring a trusted active run must retain its known mode')
        const overview = f.call('AbyssGlobalView', {})
        assert.equal(packet(overview, 'SCProtoAbyssData').last_challenge_mode, 1)
        const login = f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(packet(login, 'SCProtoAbyssData').last_challenge_mode, 1)
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
    } finally {
        f.store.close()
    }
})
