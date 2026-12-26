import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'
import { worldHatredSnapshot, playerIsInBattle } from '../src/player-battle-state.js'

test('10808 replaces both relation maps only on full solo scene entry', () => {
    const f = hitSpFixture('scene-hatred-current', { heroIds: [108001], storage: { layoutVersion: 5 } })
    const enemy = f.targets[0],
        hero = f.heroes[0]
    const enter = () => f.call('EnterWorldMap', { map_id: 100, point_id: 0 })
    const snapshot = (frames) => {
        const at = frames.findIndex((p) => p.id === 10808)
        assert.equal(frames.filter((p) => p.id === 10808).length, 1)
        assert.equal(frames[at + 1].id, 9103)
        assert.equal(f.protocol.decode(f.protocol.byId.get(9103).rsp, frames[at + 1].payload).cmd, 256)
        return f.protocol.decode(f.protocol.byId.get(10808).rsp, frames[at].payload)
    }
    try {
        const empty = { obj_info: [], player_info: [] }
        assert.deepEqual(snapshot(enter()), empty)
        const object = { id: enemy, target_obj_ids: [hero], player_obj_ids: [f.account] }
        const player = { id: String(f.account), target_obj_ids: [enemy], player_obj_ids: [] }
        const a = f.call('ObjHatredIncSync', { inc: true, info: object })
        const b = f.call('PlayerHatredIncSync', { inc: true, info: player })
        assert(![...a, ...b].some((p) => p.id === 10808))
        assert(playerIsInBattle(f.state()))
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(10808).rsp) throw Error('scene graph rollback')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(enter, /scene graph rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(snapshot(enter()), { obj_info: [object], player_info: [player] })
        assert(playerIsInBattle(f.state()))
        assert.deepEqual(worldHatredSnapshot({ world: { map_id: 101 }, combat: before.combat }), empty)
        const reset = f.call('HatredResetSync', { obj_id: enemy, is_player: false })
        assert(!reset.some((p) => p.id === 10808))
        assert.deepEqual(snapshot(enter()), empty)
        assert(!playerIsInBattle(f.state()))
    } finally {
        f.close()
    }
})
