import test from 'node:test'
import assert from 'node:assert/strict'
import { productionProgressFixture } from './production-progress-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('6112 selects the intended paid job after loss of the saved production counter', (t) => {
    const f = productionProgressFixture('production-stale-counter')
    t.after(() => f.store.close())
    const first = f.start(302001, 2)
    f.edit((s) => {
        delete s.home.nextProductGuid
    })
    const second = f.start(302001, 1)
    const jobs = () => f.state().home.productionJobs[first.guid]
    assert.equal(second.guid, first.guid)
    assert.notEqual(second.job.guid, first.job.guid)
    const wood = () =>
        f
            .state()
            .player.sbag_infos.items.filter((i) => i.itemid === 300000)
            .reduce((n, i) => n + i.itemnum, 0)
    const before = wood()
    f.finish(second, true)
    assert.equal(wood() - before, 3)
    assert.deepEqual(
        jobs().map((j) => [j.guid, j.count]),
        [[first.job.guid, 2]],
    )
    assert.throws(() => f.finish(second, true), { code: ErrorCode.ProductCancelNotEnough })
    f.finish(first, true)
    assert.equal(wood() - before, 9)
    assert.deepEqual(jobs(), [])
})

test('ambiguous production IDs cannot select the first job and remove both', (t) => {
    const f = productionProgressFixture('production-ambiguous')
    t.after(() => f.store.close())
    // The fixture defaults to legacy clocks. Run both starts with the
    // production policy that server.js supplies to Game.
    f.game.productionWorkPolicy = f.cfg.productionWorkPolicy
    const first = f.start(302001, 2)
    const second = f.start(302001, 1)
    f.edit((s) => {
        const job = s.home.productionJobs[first.guid][1]
        assert.equal(job.guid, second.job.guid)
        job.guid = first.job.guid
        assert(job.workEpoch && job.workEpoch !== first.job.workEpoch)
        s.home.productionWork.jobs[job.workEpoch].productGuid = job.guid
    })
    const prior = structuredClone(f.state())
    assert.throws(() => f.finish(first, true), { code: ErrorCode.GameConfig, message: /Ambiguous production job ID/ })
    assert.deepEqual(f.state(), prior)
    f.advance(20)
    f.call('ProductFinish', { guid: first.guid, is_all: true })
    const after = f.state().home
    assert.equal(after.productionProgress.counts['2:3:350000'], 3)
    assert.deepEqual(after.productionJobs[first.guid], [])
    assert.throws(() => f.call('ProductFinish', { guid: first.guid, is_all: true }), {
        code: ErrorCode.HomeBuildFinishNone,
    })
    assert.equal(f.state().home.productionProgress.counts['2:3:350000'], 3)
})
