import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'

test('current hot-update protocol catalogue preserves directions and round-trips the added home and task layouts', () => {
    const config = configuration(),
        protocol = new Protocol(config.base),
        lua = fs.readFileSync(path.resolve(config.tables, '../Lua/src/src/proto/MsgGenCode.lua'), 'utf8'),
        row = (id, name) => {
            assert.match(lua, new RegExp(`M\\.${name}\\s*=\\s*${id}\\b`))
            const entry = protocol.byId.get(id)
            assert.equal(entry.name, name)
            return entry
        },
        home = row(6218, 'CSProtoHomeDormInteract'),
        skip = row(9886, 'CSProtoOneKeySkipDungeonTask'),
        stuck = row(9887, 'CSPrototTaskStuckSync'),
        roundtrip = (schema, value) => assert.deepEqual(protocol.decode(schema, protocol.encode(schema, value)), value)
    assert.equal(home.req, 'cs.HomeInteract')
    assert.equal(home.rsp, undefined, 'the current dorm report has no invented acknowledgement')
    roundtrip(home.req, { action: 3, dorm_id: 1 })
    assert.equal(skip.req, 'cs.OneKeySkipDungeonTask')
    assert.equal(skip.rsp, 'cs.ProtoNullRsp')
    roundtrip(skip.req, { dungeon_id: 6219 })
    roundtrip(skip.rsp, {})
    assert.equal(stuck.req, undefined, 'the typo-named CSProtot entry is actually a server push')
    assert.equal(stuck.rsp, 'cs.TaskStuckSync')
    roundtrip(stuck.rsp, {
        stuck_record: {
            task_id: 106001,
            task_node: 1,
            times: 2,
            is_sync: true,
            stuck_time: 1797522280,
            previous_stuck_time: 0,
        },
    })
})
