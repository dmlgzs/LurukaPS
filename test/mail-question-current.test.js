import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import policy from '../configs/mail-question-links.json' with { type: 'json' }

test('10770 reads current mail templates without old survey fallback, DB writes or stale cached links', () => {
    const f = petModelFixture('mail-question-current'),
        entry = f.protocol.byName.get('CSProtoGetQuestionLink'),
        rows = f.tables.get('mail'),
        selected = rows.find((row) => row.jumpType === 0),
        guid = '18446744073709551615',
        query = () => f.call('GetQuestionLink', { u64: guid }),
        snapshot = () => ({
            state: structuredClone(f.state()),
            log: f.store.db.prepare('SELECT count(*) AS n FROM request_log').get(),
            pending: structuredClone([...f.store.pending]),
        }),
        replace = (template) =>
            f.store.transact(f.session.id, 0, (s) => {
                s.mail = [{ guid, template_id: template, collect: true, createtm: 1, effecttm: 1 }]
            })
    try {
        assert.equal(Object.hasOwn(policy, 'templates'), false)
        assert.equal(Object.hasOwn(policy, 'source'), false)
        assert(selected)
        assert(!rows.some((row) => row.id === 3003), 'old CBT3 survey is absent from current data')
        replace(selected.id)
        let before = snapshot()
        assert.throws(query, (e) => e.code === ErrorCode.MailUrlNotFound)
        assert.deepEqual(snapshot(), before)
        replace(3003)
        before = snapshot()
        assert.throws(query, (e) => e.code === ErrorCode.MailConfigError)
        assert.deepEqual(snapshot(), before)
        // Private current-table fixture, not a claim that a survey exists in
        // this release. The URL is returned only, never opened or requested.
        const current = {
            ...selected,
            id: 900001,
            jumpType: 3,
            link: 'https://survey.manjuu.com/vm/current-fixture.aspx',
        }
        f.tables.cache.set('mail', [...rows, current])
        replace(current.id)
        before = snapshot()
        f.store.transact = () => {
            throw Error('mail link query must remain read only')
        }
        assert.equal(f.protocol.decode(entry.rsp, query()[0].payload).link, current.link)
        assert.deepEqual(snapshot(), before)
        f.tables.cache.set('mail', rows)
        assert.throws(query, (e) => e.code === ErrorCode.MailConfigError)
        assert.deepEqual(snapshot(), before)
    } finally {
        f.store.close()
    }
})
