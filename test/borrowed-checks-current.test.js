import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { freezeData } from '../src/plain-data.js'
import { queryDraft } from '../src/query-draft.js'
import { prepareStamina, finishStamina } from '../src/stamina.js'
import { preparePetHandbook, takePetHandbookSync } from '../src/pet-handbook.js'
import { activeCounterSample } from '../src/daily-active.js'
import { retimeProduction } from '../src/production-time.js'
import { refreshProduction } from '../src/production.js'

test('checks after a request borrow unchanged data and copy it only to write', () => {
    const f = petModelFixture('borrowed-checks-current')
    try {
        const now = 1_800_000_000,
            settled = structuredClone(f.state())
        settled.staminaRecovery = undefined
        prepareStamina(f.tables, settled, now)
        preparePetHandbook(f.tables, settled)
        takePetHandbookSync(settled)
        settled.noviceCounters = { captures: 3, staminaSpent: 4 }
        settled.home.productionJobs = {}
        // Frozen like committed data: writing through a borrowed value throws.
        const base = freezeData(JSON.parse(JSON.stringify(settled))),
            draft = queryDraft(base, true, true),
            state = draft.state
        prepareStamina(f.tables, state, now)
        finishStamina(f.tables, state, now)
        assert.equal(preparePetHandbook(f.tables, state), false)
        assert.equal(takePetHandbookSync(state), null)
        assert.deepEqual(activeCounterSample(state), { captures: 3, stamina: 4 })
        retimeProduction(f.tables, state, now)
        refreshProduction(state, now)
        for (const field of ['staminaRecovery', 'recordPets', 'petHandbookDirtyIds', 'noviceCounters'])
            assert(draft.borrowed(field), field)

        // The next day moves the clock: only then does the draft own a copy.
        prepareStamina(f.tables, state, now + 86400)
        assert(!draft.borrowed('staminaRecovery'))
        assert.equal(state.staminaRecovery.period, base.staminaRecovery.period + 1)
    } finally {
        f.store.close()
    }
})
