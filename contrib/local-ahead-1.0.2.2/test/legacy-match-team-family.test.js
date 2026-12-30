import test from 'node:test'
import assert from 'node:assert/strict'
import { teamFixture, teamTables } from './legacy-match-team-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

const code = (value) => (error) => error.code === value
const allKibo = [...teamTables.get('kibo_duel'), ...teamTables.get('kibo_duel_pvp')]
const unique = (row) =>
    row.dungeonId &&
    teamTables.find('dungeon', row.dungeonId) &&
    allKibo.filter((other) => other.dungeonId === row.dungeonId).length === 1
const kiboPve = teamTables.get('kibo_duel').find(unique)
const kiboPvp = teamTables.get('kibo_duel_pvp').find(unique)
const material = teamTables.get('dungeon_material').find((row) => row.unlock === '2004#1')

// MultiNetComponent::ReqCreateTeam (RVA 0x458AA00) maps EMultiTeamType
// MultiBattle/Nest/KiboDuelArena/Material to WorldMapSceneType 12/22/25/101 and
// only the Nest branch sets dungeon_site. Each family owns its client table.
test('9522 resolves each client team scene family only in its own table', () => {
    const f = teamFixture({ account: 'legacy-family-create' })
    try {
        assert(kiboPve && kiboPvp && material)
        f.call(1, 'CreateMatchTeam', { dungeon_id: kiboPve.dungeonId, scene_type: 25 })
        assert.deepEqual(
            (({ dungeon_id, scene_type, site_id, kind, config_id }) => ({
                dungeon_id,
                scene_type,
                site_id,
                kind,
                config_id,
            }))(f.room().target),
            { dungeon_id: kiboPve.dungeonId, scene_type: 25, site_id: 0, kind: 'kibo_pve', config_id: kiboPve.id },
        )
        f.call(1, 'LeaveMatchTeam', {})
        f.call(1, 'CreateMatchTeam', { dungeon_id: kiboPvp.dungeonId, scene_type: 25 })
        assert.equal(f.room().target.kind, 'kibo_pvp')
        assert.equal(f.room().target.config_id, kiboPvp.id)
        f.call(1, 'LeaveMatchTeam', {})
        f.call(1, 'CreateMatchTeam', { dungeon_id: material.dungeonId, scene_type: 101 })
        assert.equal(f.room().target.kind, 'material')
        assert.equal(f.room().target.config_id, material.id)
        f.call(1, 'LeaveMatchTeam', {})
        // nestcoop_level has 0 rows in this client: the family is implemented
        // but has no playable level, so it is a configuration miss, not a
        // silent fallback to an entrust dungeon.
        assert.throws(
            () => f.call(1, 'CreateMatchTeam', { dungeon_id: material.dungeonId, scene_type: 22, dungeon_site: 1 }),
            code(ErrorCode.DungeonConfNotExist),
        )
        // A level id from another family never resolves across the boundary.
        assert.throws(
            () => f.call(1, 'CreateMatchTeam', { dungeon_id: kiboPve.dungeonId, scene_type: 12 }),
            code(ErrorCode.DungeonConfNotExist),
        )
        assert.throws(
            () => f.call(1, 'CreateMatchTeam', { dungeon_id: material.dungeonId, scene_type: 12, dungeon_site: 1 }),
            code(ErrorCode.ReqParamsError),
        )
        assert.throws(
            () => f.call(1, 'CreateMatchTeam', { dungeon_id: material.dungeonId, scene_type: 26 }),
            code(ErrorCode.FunctionClosed),
        )
        assert.equal(f.room(), null)
    } finally {
        f.store.close()
    }
})

test('a Kibo Arena family room invites, validates and survives a reload with its own scene type', () => {
    const f = teamFixture({ account: 'legacy-family-invite' })
    try {
        f.call(1, 'CreateMatchTeam', { dungeon_id: kiboPve.dungeonId, scene_type: 25 })
        const room = f.room()
        f.call(1, 'InviteJoin', { pid: f.id(2), position: 1, dungeon_id: kiboPve.dungeonId })
        f.call(2, 'ReplyInviteJoin', { invite_id: String(room.id), is_accept: true, dungeon_id: kiboPve.dungeonId })
        assert.equal(f.room(2).members.length, 2)
        assert.equal(f.room(2).target.scene_type, 25)
        // Re-login rebuilds the optional room view from its saved payload.
        f.relog(2)
        assert.equal(f.room(2).target.scene_type, 25)
        assert.equal(f.room(2).members.length, 2)
        // Saving a kind that does not belong to the scene family is rejected
        // on read, never repaired by guessing another table.
        const damaged = f.room()
        damaged.target.kind = 'material'
        f.store.db
            .prepare('UPDATE legacy_match_rooms SET payload=? WHERE id=?')
            .run(JSON.stringify(damaged), damaged.id)
        assert.throws(() => f.room(), code(ErrorCode.GameConfig))
    } finally {
        f.store.close()
    }
})
