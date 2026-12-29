import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { configTime } from '../src/shops.js'
import { ErrorCode } from '../src/error-codes.js'
import { publicProfile } from '../src/public-profile.js'

test('11453 credits one frame per claimed rotation and 5104/6141 show the same authoritative number', () => {
    const f = petModelFixture('player-card-rotation')
    const { tables, game, store, session, protocol } = f
    const frame = tables.get('playercard_dress').find((x) => x.type === 102 && x.countAvailable === 1)
    const seasons = tables.get('abbys_time').toSorted((a, b) => configTime(a.startTime) - configTime(b.startTime))
    const setup = (season) => {
        game.clock = () => configTime(season.startTime) + 60
        store.transact(session.id, 0, (s) => {
            const levels = Object.fromEntries(
                season.level
                    .split('|')
                    .map(Number)
                    .map((id) => [id, { passed: true, star_num: tables.find('abbys_level', id).star }]),
            )
            s.abyss = { modes: {}, rotation: { id: season.id, levels, starClaims: [] } }
        })
    }
    const bag = (packets) => {
        const data = protocol.decode(protocol.byId.get(5104).rsp, packets.find((x) => x.id === 5104).payload)
        if (packets.some((p) => p.id === 5001)) assert.ok(data.bags.length > 1)
        else assert.equal(data.bags.length, 1)
        const owned = data.bags.filter((x) => x.config === frame.id)
        assert.equal(owned.length, 1)
        return owned[0].num
    }
    const claim = () => f.call('AbyssGetStarReward', { mode: 3 })
    const stand = () => publicProfile(f.state().player.basic_info).stand_plates
    try {
        setup(seasons[0])
        assert.equal(bag(claim()), 1)
        f.call('ChangeStandPlates', { profile_frame: frame.id, profile_frame_num: 99 })
        assert.equal(stand().profile_frame_num, 1)
        assert.throws(claim, { code: ErrorCode.AbyssStarRewardAlready })
        setup(seasons[1])
        const encode = protocol.encode
        protocol.encode = function (type, data, ...rest) {
            if (type === protocol.byId.get(5104).rsp) throw Error('frame-count-wire')
            return encode.call(this, type, data, ...rest)
        }
        try {
            assert.throws(claim, /frame-count-wire/)
        } finally {
            protocol.encode = encode
        }
        assert.equal(stand().profile_frame_num, 1)
        assert.deepEqual(f.state().abyss.rotation.starClaims, [])
        assert.equal(bag(claim()), 2)
        assert.equal(stand().profile_frame_num, 2)
        assert.equal(bag(f.call('EnterGame', { open_id: f.name }, {})), 2)
        f.call('ChangeStandPlates', { profile_frame: 10201 })
        assert.equal(stand().profile_frame_num, undefined)
        f.call('ChangeStandPlates', { profile_frame: frame.id })
        assert.equal(stand().profile_frame_num, 2)
    } finally {
        store.close()
    }
})
