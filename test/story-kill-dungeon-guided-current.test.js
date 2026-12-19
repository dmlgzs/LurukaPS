import test from 'node:test'
import assert from 'node:assert/strict'
import { story600004Fixture, sceneBoss } from './story-600004-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

test('10799 binds a scene-zero guided condition to its owned dungeon and still requires the configured boss story', () => {
    const f = story600004Fixture('story-kill-dungeon-guided')
    try {
        const request = { guid: [sceneBoss] },
            before = structuredClone(f.state())
        assert.throws(() => f.call('StoryKill', request), /story has not played/)
        assert.deepEqual(f.state(), before)
        f.call('SetStoryId', { story_id: 440441, story_type: 3, is_skip: true })
        const accepted = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value, ...args) {
            if (type === f.protocol.byName.get('CSProtoObjBattleInfoSync').rsp) throw Error('dungeon-story-kill-codec')
            return encode.call(this, type, value, ...args)
        }
        try {
            assert.throws(() => f.call('StoryKill', request), /dungeon-story-kill-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), accepted)
        f.call('StoryKill', request)
        assert.equal(f.state().combat.entities[sceneBoss].hp, 0)
        assert.equal(f.progress(), 1)
        assert.deepEqual(f.state().storyKillReceipts['6304011:' + sceneBoss].story_ids, [440441])
        f.call('StoryKill', request)
        assert.equal(f.progress(), 1)
    } finally {
        f.store.close()
    }
})

test('a global guided kill goal outside the admitted dungeon never authorizes a story kill', () => {
    const f = story600004Fixture('story-kill-dungeon-scope')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.storyIds = [...(s.storyIds ?? []), 440441]
            s.storyCampaign.task_ids = []
        })
        assert.throws(
            () => f.call('StoryKill', { guid: [sceneBoss] }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.equal(f.progress(), 0)
        f.store.transact(f.session.id, 0, (s) => {
            s.storyCampaign.task_ids = [600004]
            s.storyCampaign.status = 4
        })
        assert.throws(
            () => f.call('StoryKill', { guid: [sceneBoss] }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.equal(f.progress(), 0, 'an abandoned dungeon does not inherit force-kill admission')
    } finally {
        f.store.close()
    }
})

test('login does not replay old or current-epoch story kill logs; an admitted live request remains idempotent', () => {
    const f = story600004Fixture('story-kill-current-recovery'),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-kill-current-')),
        file = path.join(dir, 'errors.jsonl'),
        request = { guid: [sceneBoss] },
        hash = createHash('sha256')
            .update(f.protocol.encode(f.protocol.byId.get(10799).req, request))
            .digest('hex')
    try {
        const write = (time) =>
            fs.writeFileSync(
                file,
                JSON.stringify({
                    phase: 'dispatch',
                    account_id: f.session.id,
                    message_id: 10799,
                    error_code: ErrorCode.InvalidArgument,
                    error: 'Enemy group has no configured story kill',
                    request,
                    payload_sha256: hash,
                    time: new Date(time * 1000).toISOString(),
                }) + '\n',
            )
        f.game.taskEventDiagnosticsFile = file
        const relog = () => f.call('EnterGame', { open_id: f.name }, {})
        write(1800000000)
        relog()
        assert.equal(f.progress(), 0, 'a failed log is not permission to skip an unplayed story')
        f.call('SetStoryId', { story_id: 440441, story_type: 3, is_skip: true })
        write(1799999999)
        relog()
        assert.equal(f.progress(), 0, 'an older attempt cannot kill a newly admitted boss')
        write(1800000000)
        relog()
        assert.equal(f.progress(), 0, 'even a matching current-epoch log is diagnostic data, not a live request')
        assert.notEqual(f.state().combat?.entities[sceneBoss]?.hp, 0)
        f.call('StoryKill', request)
        assert.equal(f.state().combat.entities[sceneBoss].hp, 0)
        assert.equal(f.progress(), 1)
        f.call('StoryKill', request)
        assert.equal(f.progress(), 1)
    } finally {
        f.store.close()
        if (fs.existsSync(file)) fs.unlinkSync(file)
        fs.rmdirSync(dir)
    }
})
