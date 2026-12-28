import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { productionWorkGameFixture } from './production-work-game-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { refreshHomeWorkState } from '../src/home-work-state.js'
import { preciseStationPetPresentation } from '../src/home-station-lock.js'
import { savedRow } from './helpers/committed-player.js'
import runtimePolicy from '../configs/production-work-policy.json' with { type: 'json' }

test('current work snapshots follow accepted production/collection intervals, rollback with6517, settle on tick and clear only owned state', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-home-work-')), 'private.sqlite'),
        f = productionWorkGameFixture('home-work-state-current', {
            file,
            satiety: 0,
            productionWorkPolicy: runtimePolicy,
        }),
        encode = f.protocol.encode,
        sql = () => savedRow(f.store, f.session.id),
        wire = (packets, guid = f.workerGuid) =>
            packets
                .filter((p) => p.id === 6517)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).pet_infos?.pets ?? [])
                .findLast((p) => p.guid === guid)
    try {
        assert.equal(f.pet().auto_state, 0, 'an assignment without an execution interval is idle')
        assert.equal(wire(f.start(2)).auto_state, 3)
        assert.equal(f.job().workPaused, true)
        f.store.transact(
            f.session.id,
            0,
            (s) => {
                s.homeWorkPendingCheckpoint = true
            },
            { defer: true },
        )
        const before = structuredClone(f.state()),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            type = f.protocol.byName.get('CSProtoPetInfoSync').rsp
        let intercepted = false
        f.protocol.encode = function (name, value, ...rest) {
            if (name === type && value.pet_infos?.pets.some((p) => p.guid === f.workerGuid && p.auto_state === 1)) {
                intercepted = true
                throw Error('home-work-state-codec')
            }
            return encode.call(this, name, value, ...rest)
        }
        assert.throws(() => f.addFood(), /home-work-state-codec/)
        assert(intercepted)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), disk)
        assert.equal(f.store.pending.get(f.session.id), pending)
        assert.equal(wire(f.addFood()).auto_state, 1)
        assert.equal(f.pet().work_pause, false)
        const output = f.bag(350000),
            seconds = f.job().seconds,
            idle = wire(f.advance(2 * seconds + 1))
        assert.equal(idle.auto_state, 0)
        assert.equal(f.job().workCompleted, 2)
        assert.equal(f.bag(350000), output, 'state projection does not claim or manufacture products')
        assert.equal(wire(f.restart()).auto_state, 0)
        f.call('ProductFinish', { guid: 1, is_all: true })
        assert.equal(f.bag(350000), output + 2)
        assert.equal(
            wire(f.call('PetStationed', { pet_guid: f.workerGuid, build_guid: 1, build_type: 1 })).auto_state,
            0,
        )
        assert.equal(
            f.state().home.workStates.managed[f.workerGuid],
            undefined,
            'cancel drops only this projection ownership',
        )

        const station = f.tables.get('home_building_homecollection')[0],
            buildGuid = 992527
        let collector
        f.edit((s) => {
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 1 }])
            collector = s.pets.findLast((p) => p.config_id === 500001).guid
            const pet = s.pets.find((p) => p.guid === collector)
            pet.labor_infos = String(station.laborType)
                .split('|')
                .map((id) => ({ labor_id: Number(id), labor_grade: 1 }))
            s.home.builds.push({
                guid: buildGuid,
                build_id: station.id,
                build_type: 24,
                status: 1,
                locate: { block_id: 101, anchor: 6750200, direction: 0 },
            })
        })
        const working = wire(
            f.call('PetStationed', { pet_guid: collector, build_guid: buildGuid, build_type: 1 }),
            collector,
        )
        assert.equal(working.auto_state, 1)
        assert.equal(working.work_status, 2)
        assert.equal(working.station_lock, true)
        const snapshot = f.state(),
            clocks = structuredClone(snapshot.home.collectionProduction[buildGuid]),
            shadow = {
                ...snapshot,
                home: {
                    ...snapshot.home,
                    collectionProduction: {
                        ...snapshot.home.collectionProduction,
                        [buildGuid]: { ...clocks, blocked: true },
                    },
                },
            }
        // A blocked-clock checkpoint checks the projection, not the full-store
        // gameplay policy or the origin of that pause.
        const project = (state) =>
            preciseStationPetPresentation(f.tables, state, {
                pet_infos: { pets: [state.pets.find((p) => p.guid === collector)] },
            }).pet_infos.pets[0]
        const free = {
            ...snapshot,
            home: { ...snapshot.home, automation: { ...snapshot.home.automation, free: { [buildGuid]: collector } } },
        }
        assert.equal(project(free).work_status, 2)
        assert.equal(project(free).station_lock, false)
        assert.equal(snapshot.pets.find((p) => p.guid === collector).work_status, 1)
        assert.equal(refreshHomeWorkState(f.tables, shadow, f.now()), true)
        assert.equal(shadow.pets.find((p) => p.guid === collector).auto_state, 3)
        assert.equal(project(shadow).work_status, 1)
        assert.deepEqual(shadow.home.collectionProduction[buildGuid], { ...clocks, blocked: true })
        assert.deepEqual(f.state(), snapshot, 'private projection cannot mutate the borrowed live state')
        assert.equal(
            wire(f.call('PetStationed', { pet_guid: collector, build_guid: buildGuid, build_type: 1 }), collector)
                .auto_state,
            0,
        )
        f.edit((s) => {
            s.pets.find((p) => p.guid === collector).auto_state = 2
        })
        assert.equal(wire(f.restart(), collector).auto_state, 2, 'unowned legacy Eat state is not rewritten')
        assert.equal(f.state().home.workStates.managed[collector], undefined)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
