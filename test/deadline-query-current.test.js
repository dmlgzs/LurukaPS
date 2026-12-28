import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { deadlineQuery } from '../src/deadline-query.js'
import { TeamV2Preparation } from '../src/team-v2-preparation.js'

test('deadline reads reuse statements, skip idle work and never cache rolled-back rows', () => {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE timers(id INTEGER PRIMARY KEY, due_at INTEGER NOT NULL)')
    let preparations = 0,
        reads = 0
    const measured = {
        get inTransaction() {
            return db.inTransaction
        },
        prepare(sql) {
            preparations++
            const statement = db.prepare(sql)
            return {
                all(...args) {
                    reads++
                    return statement.all(...args)
                },
                pluck() {
                    statement.pluck()
                    return {
                        get() {
                            reads++
                            return statement.get()
                        },
                    }
                },
            }
        },
    }
    try {
        const due = deadlineQuery(
                measured,
                'SELECT id,due_at FROM timers WHERE due_at<=? ORDER BY due_at,id',
                'SELECT MIN(due_at) FROM timers',
            ),
            write = db.prepare('INSERT OR REPLACE INTO timers(id,due_at) VALUES (?,?)'),
            put = (id, at) => {
                due.invalidate()
                write.run(id, at)
            }
        assert.deepEqual(due.read(0), [])
        due.refresh()
        const idle = reads
        for (let i = 1; i < 100; i++) assert.equal(due.read(i), null)
        assert.equal(reads, idle, 'no SQL at all for an empty committed timer set')
        put(1, 200)
        assert.deepEqual(due.read(100), [])
        due.refresh()
        assert.equal(due.read(199), null)
        assert.deepEqual(due.read(200), [{ id: 1, due_at: 200 }])
        put(2, 150)
        assert.deepEqual(due.read(150), [{ id: 2, due_at: 150 }])
        due.refresh()
        assert.throws(
            db.transaction(() => {
                due.invalidate()
                db.exec('DELETE FROM timers')
                assert.deepEqual(due.read(150), [])
                due.refresh()
                throw Error('rollback timers')
            }),
            /rollback timers/,
        )
        assert.deepEqual(due.read(150), [{ id: 2, due_at: 150 }], 'uncommitted empty state never becomes cached')
        due.refresh()
        due.invalidate()
        assert.throws(() => write.run(3, null), /NOT NULL/)
        assert.deepEqual(
            due.read(200).map((row) => row.id),
            [2, 1],
        )
        assert.equal(preparations, 2, 'only one prepared due query and one prepared minimum query')
        const reopened = deadlineQuery(
            measured,
            'SELECT id,due_at FROM timers WHERE due_at<=? ORDER BY due_at,id',
            'SELECT MIN(due_at) FROM timers',
        )
        assert.equal(reopened.read(200).length, 2, 'a new owner reads existing timers')
    } finally {
        db.close()
    }
})

test('preparation writes invalidate an idle or future deadline while rolled-back rows remain invisible', () => {
    const db = new Database(':memory:')
    let roomsRead = 0
    const teams = {
        db,
        requireTransaction() {
            assert(db.inTransaction)
        },
        getRoom() {
            roomsRead++
            return null
        },
    }
    try {
        const preparation = new TeamV2Preparation(teams),
            record = { team_id: '1', status: 'preparing', deadline_ms: 2000 },
            save = db.transaction((value) => preparation.save(value))
        assert.deepEqual(preparation.maintenance(0), [])
        save(record)
        preparation.maintenance(1)
        assert.equal(roomsRead, 0)
        preparation.maintenance(2)
        assert.equal(roomsRead, 1, 'inclusive deadline wakes the existing reconciliation path')
        save({ ...record, status: 'cancelled' })
        preparation.maintenance(2)
        const reads = roomsRead
        assert.throws(
            db.transaction(() => {
                preparation.save({ ...record, team_id: '2', deadline_ms: 3000 })
                throw Error('failed preparation write')
            }),
            /failed preparation write/,
        )
        preparation.maintenance(3)
        assert.equal(roomsRead, reads)
        save({ ...record, deadline_ms: 4000 })
        const reopened = new TeamV2Preparation(teams)
        reopened.maintenance(4)
        assert.equal(roomsRead, reads + 1, 'a restarted owner discovers persisted deadlines')
    } finally {
        db.close()
    }
})
