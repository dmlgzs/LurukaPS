import test from 'node:test'
import assert from 'node:assert/strict'
import { setup, tables, letters } from './pami-fixture.js'
import { preparePamiMail } from '../src/pami-mail.js'
import { ErrorCode } from '../src/error-codes.js'

// Client evidence: PamiStore.PAMI_LETTER_FINISH_CONDITION = 12082, and
// PamiLetterTextFlag is NotRead|NotReplied|NotRewarded. A letter finishes only
// after its latest text is read, the dialogue reached a terminal reply and
// every reached attachment is claimed; 12082#<id> then admits the successor.
test('12082 admits the successor only after the predecessor is finished, and rejects a dangling predecessor', () => {
    const f = setup()
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.player.heros_info.heros.find((h) => h.conf_id === 101010).favorability_lv = 3
            const entry = s.pamiMail.letters[10681],
                text = tables.find('pami_letter_text', entry.reply[0].text_id),
                terminal = tables
                    .get('pami_letter_reply')
                    .find((reply) => reply.teamId === text.teamId && reply.textId === 0)
            assert(terminal)
            entry.reply[0].record = terminal.id
            entry.reply[0].reply_timestamp = f.now()
            entry.latest_read = true
            entry.read_at = f.now()
            s.pamiMail.revision++
        })
        const base = f.state(),
            positive = structuredClone(base)
        preparePamiMail(tables, positive, f.now())
        assert(positive.pamiMail.letters[10681].completed_at !== undefined)
        assert(positive.pamiMail.letters[10682], 'finished 12082 predecessor admits the successor')
        // Reverse: an unfinished conversation is not admitted even after the
        // stored completion stamp is removed, because the evaluator recomputes
        // it from the saved reply/read/reward state.
        const unfinished = structuredClone(base)
        delete unfinished.pamiMail.letters[10681].completed_at
        delete unfinished.pamiMail.observed
        unfinished.pamiMail.letters[10681].latest_read = false
        preparePamiMail(tables, unfinished, f.now())
        assert.equal(unfinished.pamiMail.letters[10681].completed_at, undefined)
        assert.equal(unfinished.pamiMail.letters[10682], undefined)
        // A 12082 token that does not reference an earlier letter of the same
        // group is a configuration error, not an eternal silent lock.
        const invalid = structuredClone(base),
            list = tables
                .get('pami_letter_list')
                .map((row) => (row.id === 10682 ? { ...row, condition: '12082#999999' } : row)),
            wrapper = {
                dir: tables.dir,
                get: (name) => (name === 'pami_letter_list' ? list : tables.get(name)),
                find: (name, id) => tables.find(name, id),
            }
        assert.throws(
            () => preparePamiMail(wrapper, invalid, f.now()),
            (error) => error.code === ErrorCode.PamiLetterTextConfFail,
        )
    } finally {
        f.close()
    }
})

test('a letter with an unclaimed reached attachment never finishes', () => {
    const f = setup()
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.player.heros_info.heros.find((h) => h.conf_id === 101010).favorability_lv = 3
            const entry = s.pamiMail.letters[10681],
                text = tables.find('pami_letter_text', entry.reply[0].text_id),
                terminal = tables
                    .get('pami_letter_reply')
                    .find((reply) => reply.teamId === text.teamId && reply.textId === 0)
            entry.reply[0].record = terminal.id
            entry.reply[0].reply_timestamp = f.now()
            entry.latest_read = true
            entry.read_at = f.now()
            s.pamiMail.revision++
        })
        const textId = f.state().pamiMail.letters[10681].reply[0].text_id,
            texts = tables
                .get('pami_letter_text')
                .map((row) => (row.id === textId ? { ...row, reward: '3#501001#1' } : row)),
            wrapper = {
                dir: tables.dir,
                get: (name) => (name === 'pami_letter_text' ? texts : tables.get(name)),
                find: (name, id) => tables.find(name, id),
            },
            unclaimed = f.state()
        preparePamiMail(wrapper, unclaimed, f.now())
        assert.equal(unclaimed.pamiMail.letters[10681].completed_at, undefined)
        assert.equal(unclaimed.pamiMail.letters[10682], undefined)
        const claimed = f.state()
        claimed.pamiMail.letters[10681].reward = [textId]
        preparePamiMail(wrapper, claimed, f.now())
        assert(claimed.pamiMail.letters[10681].completed_at !== undefined)
        assert(claimed.pamiMail.letters[10682])
    } finally {
        f.close()
    }
})
