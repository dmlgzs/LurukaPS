import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { achievementFixture } from './achievement-fixture.js'
import { journeyModel } from '../src/journey.js'
import { heroPhotoRule, heroPhotoRevision, heroPhotoValue } from '../src/hero-photo-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('actual9904 hero-photo shutter fact updates journey before ACK, rolls back atomically and survives repeat/relogin', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hero-photo-journey-')),
        file = path.join(dir, 'runtime.sqlite'),
        name = 'current-hero-photo-source'
    let f = achievementFixture(name, file)
    const sql = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id)
    try {
        const rows = journeyModel(f.tables).targets.filter((r) => r.tokens[0] === 16073)
        assert.equal(rows.length, 1)
        assert.equal(rows[0].id, 3070401)
        assert(rows[0].supported)
        assert(heroPhotoRule(f.tables, [16073, 0, 1]))
        assert(!heroPhotoRule(f.tables, [16073, 0, 2]), 'no invented multi-shot counting rule')
        assert(!heroPhotoRule(f.tables, [16073, 107002, 1]), 'future hero selector needs its own evidence')
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.clientBehaviour = [{ key: 16073, args: [107002, 1], time: 1799999999 }]
        })
        f.call('ClientBehaviourRecord', { key: 1, args: [] })
        assert.equal(heroPhotoValue(f.tables, f.state(), [16073, 0, 1]), 0, 'telemetry is not historical evidence')
        const before = f.state(),
            saved = sql(),
            encode = f.protocol.encode,
            sync = f.protocol.byName.get('SCProtoJourneySync')
        f.protocol.encode = function (type, data) {
            if (
                type === sync.rsp &&
                data.journey_target?.some(
                    (r) => r.target_id === 3070401 && r.target_progress?.some((v) => v.condition_val === 1),
                )
            )
                throw Error('hero-photo-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => f.call('ClientBehaviourRecord', { key: 16073, args: [107002, 1] }), /hero-photo-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), saved)
        assert.throws(
            () => f.call('ClientBehaviourRecord', { key: 16073, args: [107002, 2] }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => f.call('ClientBehaviourRecord', { key: 16073, args: [0xffffffff, 1] }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), saved)
        assert(
            !f.state().player.heros_info.heros.some((h) => h.conf_id === 107002),
            'reported config need not be an owned permanent hero',
        )
        const packets = f.call('ClientBehaviourRecord', { key: 16073, args: [107002, 1] }),
            index = packets.findIndex((p) => p.id === sync.id)
        assert(index >= 0 && index < packets.findIndex((p) => p.id === 9904))
        const target = f.protocol
            .decode(sync.rsp, packets[index].payload)
            .journey_target.find((r) => r.target_id === 3070401)
        assert.equal(target.target_progress[0].condition_val, 1)
        assert.equal(f.state().journey.targets[3070401].complete, true)
        assert.deepEqual(f.state().heroPhotoProgress, { version: 1, firstHeroId: 107002 })
        const revision = f.state().journey.targetRevision
        f.call('ClientBehaviourRecord', { key: 16073, args: [107002, 1] })
        f.call('ClientBehaviourRecord', { key: 16073, args: [f.tables.get('hero')[0].id, 1] })
        assert.equal(
            f.state().journey.targetRevision,
            revision,
            'additional subjects/repeated shots do not duplicate the one-time fact',
        )
        assert.equal(f.state().heroPhotoProgress.firstHeroId, 107002)
        assert.equal(heroPhotoRevision({ heroPhotoProgress: { version: 1, firstHeroId: 0xfffffffe } }), 1)
        assert.throws(
            () => heroPhotoRevision({ heroPhotoProgress: { version: 1, firstHeroId: 0 } }),
            (e) => e.code === ErrorCode.GameConfig,
        )
        f.store.close()
        f = achievementFixture(name, file)
        assert.equal(f.state().heroPhotoProgress.firstHeroId, 107002)
        assert.equal(f.state().journey.targets[3070401].complete, true)
        assert.equal(JSON.parse(sql().state).heroPhotoProgress.firstHeroId, 107002)
    } finally {
        f.store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
