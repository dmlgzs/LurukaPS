import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { productionWorkGameFixture, giveProductionWorker } from './production-work-game-fixture.js'
import { productionSeconds } from '../src/production-time.js'
import { ErrorCode } from '../src/error-codes.js'
import { createPets } from '../src/pets.js'
import { savedRow } from './helpers/committed-player.js'
import { bagItems } from './helpers/valid-player-data.js'
import runtimePolicy from '../configs/production-work-policy.json' with { type: 'json' }

test('workbench duration matches the float32 client at the grade 55 whole-second boundary', () => {
    const f = productionWorkGameFixture('workbench-precise-duration', {
        productionWorkPolicy: runtimePolicy,
        layoutVersion: 5,
    })
    try {
        let worker
        f.edit((s) => {
            s.home.technology.levels[33020] = { level: 1, lastTime: 0 }
            worker = createPets(f.tables, s, 500129, 1)[0]
            assert.equal(f.tables.find('pet_home_talent', worker.config_id).laborScoreLimit, '50#70')
            Object.assign(worker, { satiety_val: 100, talent_id: [], labor_infos: [{ labor_id: 2, labor_grade: 55 }] })
            s.player.sbag_infos.items.push(
                ...bagItems([
                    { itemid: 350000, itemnum: 10 },
                    { itemid: 353000, itemnum: 6 },
                ]),
            )
        })
        f.call('PetStationed', { pet_guid: worker.guid, build_guid: 1, build_type: 1 })
        const station = () => f.state().home.builds.find((b) => b.guid === 1)
        const recipe = f.recipes.find('products', 180010)
        assert.equal(recipe.time, 60)
        assert.equal(f.tables.find('home_labor_efficiency', 55).TimeReduct, 5500)
        f.call('ProductStart', { build_guid: 1, product_id: recipe.id, count: 2 })
        assert.equal(f.job().seconds, 27)
        assert.equal(station().product[0].finish_time, f.now() + 27)
        assert.equal(station().product[0].total_finish_time, f.now() + 54)
        f.advance(26)
        const claim = () => f.call('ProductFinish', { guid: 1, is_all: true })
        assert.throws(claim, /No finished/)
        const before = f.bag(1800007)
        f.advance(1)
        claim()
        assert.equal(f.bag(1800007), before + 1)
        f.advance(27)
        claim()
        assert.equal(f.bag(1800007), before + 2)
    } finally {
        f.close()
    }
})

test('current furnace talent and technology quote matches actual paid production, settlement and cold ownership under the runtime work policy', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-current-furnace-')), 'private.sqlite'),
        f = productionWorkGameFixture('current-furnace-duration', {
            file,
            satiety: 100,
            productionWorkPolicy: runtimePolicy,
        }),
        buildGuid = 992526,
        buildId = 20041,
        stock = (id) => f.bag(id),
        sql = () => savedRow(f.store, f.session.id),
        encode = f.protocol.encode
    let worker
    try {
        assert.equal(f.state().starterProfile.mode, 'normal')
        assert.equal(f.policy.runtimeDefaultEnabled, true)
        f.edit((s) => {
            s.player.basic_info.lv = 45
            s.home.technology.levels[11020] = { level: 1, lastTime: 0 }
            s.home.technology.levels[11048] = { level: 1, lastTime: 0 }
            worker = giveProductionWorker(f.tables, s, buildId)
            assert(worker.labor_infos.some((entry) => entry.labor_id === 1))
            // Trusted legal worker checkpoint; no automatic roster or trial
            // actor supplies the station, materials or current tech ownership.
            Object.assign(worker, { satiety_val: 100, talent_id: [30030110] })
            worker.labor_infos = worker.labor_infos.map((entry) =>
                entry.labor_id === 1 ? { ...entry, labor_grade: 20 } : entry,
            )
            s.home.builds.push({
                guid: buildGuid,
                build_id: buildId,
                build_type: 2,
                status: 1,
                locate: { block_id: 101, anchor: 6750239, direction: 0 },
                product: [],
            })
            s.home.inventory.push({ build_id: buildId, total_num: 1, used_num: 1, unlock: true })
            for (const itemid of [303001, 350006, 303000])
                s.player.sbag_infos.items.push(...bagItems([{ itemid, itemnum: 10 }]))
        })
        const workerId = worker.guid,
            stationed = f.call('PetStationed', { pet_guid: workerId, build_guid: buildGuid, build_type: 1 }),
            station = () => f.state().home.builds.find((build) => build.guid === buildGuid),
            recipe = f.recipes.find('products', 304006)
        assert(stationed.some((p) => p.id === 6517))
        assert.equal(station().station_pet_guid, workerId)
        assert.equal(recipe.time, 6)
        assert.equal(f.tables.get('home_talent').find((row) => row.talentId === 30030110).buffParams, '300')
        assert.equal(f.tables.find('home_technology', 1104801).buffParams, '1667')
        assert.equal(f.tables.find('home_labor_efficiency', 20).TimeReduct, 2000)
        // Current0601cd60 intentionally skips CollectAndMergePet for isProduct;
        // talentIds supply3%, science supplies16.67%, labor is applied once
        // by0601cd5b/0601cd55: float32(6 * (1-.1967) * (1-.2)), floor=3.
        assert.equal(productionSeconds(f.tables, f.state(), station(), recipe), 3)
        const request = { build_guid: buildGuid, product_id: recipe.id, count: 2 },
            startType = f.protocol.byName.get('CSProtoProductStart').rsp,
            before = structuredClone(f.state()),
            disk = sql()
        f.protocol.encode = function (type, ...args) {
            if (type === startType) throw Error('furnace-start-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.call('ProductStart', request), /furnace-start-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), disk)
        f.protocol.encode = encode
        f.call('ProductStart', request)
        const job = f.state().home.productionJobs[buildGuid][0]
        assert.equal(job.seconds, 3)
        assert.equal(job.count, 2)
        assert(job.workEpoch > 0)
        assert.equal(station().product[0].finish_time, f.now() + 3)
        assert.equal(station().product[0].total_finish_time, f.now() + 6)
        assert.equal(stock(303001), 6)
        assert.equal(stock(350006), 8)
        assert.equal(stock(303000), 8)
        const output = stock(353016)
        f.advance(2)
        assert.throws(() => f.call('ProductFinish', { guid: buildGuid, is_all: true }), /No finished/)
        assert.equal(stock(353016), output)
        f.advance(4)
        f.call('ProductFinish', { guid: buildGuid, is_all: true })
        assert.equal(stock(353016), output + 2)
        assert.equal(f.state().home.productionJobs[buildGuid].length, 0)
        assert.throws(() => f.call('ProductFinish', { guid: buildGuid, is_all: true }), {
            code: ErrorCode.HomeBuildFinishNone,
            message: 'No finished production available',
        })
        assert.equal(stock(353016), output + 2)
        f.restart()
        assert.equal(stock(353016), output + 2)
        assert.equal(stock(303001), 6)
        assert.equal(station().station_pet_guid, workerId)
        assert.equal(f.state().pets.find((pet) => pet.guid === workerId).work_build, buildGuid)
        assert.equal(f.state().home.productionJobs[buildGuid]?.length ?? 0, 0)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
