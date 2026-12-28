import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { GachaArtwork } from '../src/gacha-artwork.js'
import images from '../configs/gacha-artwork.json' with { type: 'json' }
import buildingPolicy from '../configs/home-building-compatibility.json' with { type: 'json' }
import shortcutPolicy from '../configs/item-shortcut-compatibility.json' with { type: 'json' }
import { configureSourceDiagnostics } from '../src/source-diagnostics.js'
import { starterProfileMode } from '../src/starter-profile.js'
import { currentHeroAvailable } from '../src/hero-compatibility.js'
import { petModelPresentation } from '../src/pet-model-presentation.js'
import { homeBuildingAvailability } from '../src/home-building-availability.js'
import { compileItemShortcutCompatibility } from '../src/item-shortcut-compatibility.js'
import { projectSavedSocialWheel } from '../src/social-wheel-compatibility.js'
import { currentPlayableObjectOffset } from '../src/current-playable-object-offset.js'
import offsets from '../configs/playable-object-offsets.json' with { type: 'json' }
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { currentTaskAvailable } from '../src/task-compatibility.js'
import { repairSavedWorldRepairs, isCurrentSavedWorldObject } from '../src/world-repairs.js'

test('build labels are advisory and unrelated catalogue additions keep existing legacy projections and asset lookups usable', () => {
    const cfg = configuration(),
        warnings = [],
        logger = { warn: (s) => warnings.push(s) },
        base = new Tables(cfg.tables),
        upgraded = Object.create(base),
        overridden = new Map(),
        future = structuredClone(images)
    upgraded.indices = new Map()
    upgraded.get = (name) => overridden.get(name) ?? base.get(name)
    for (const name of [
        'hero',
        'pet',
        'home_building',
        'common_item',
        'playable',
        'social_wheel',
        'task',
        'worldmap_100',
    ]) {
        const rows = base.get(name),
            extra = { ...rows[0], id: 90000001 }
        if (name === 'social_wheel') {
            extra.type = 2
            extra.action = 'FutureExtraAction'
        }
        overridden.set(name, [...rows, extra])
    }
    configureSourceDiagnostics(cfg, logger)
    try {
        future.source.client_version = '9.8.7'
        future.source.table_version = '99999991'
        future.source.asset_version = '99999992'
        assert.equal(new GachaArtwork(future).images.size, images.images.length)
        assert(warnings.some((s) => s.includes('gacha-artwork') && s.includes('source-version-differs')))
        const corrupt = structuredClone(future)
        corrupt.images[0].sha256 = '0'.repeat(64)
        assert.throws(
            () => new GachaArtwork(corrupt),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.equal(
            starterProfileMode({ starterProfile: { schemaVersion: 1, mode: 'normal', clientVersion: '9.8.7.65' } }),
            'normal',
        )
        assert.throws(
            () => starterProfileMode({ starterProfile: { schemaVersion: 2, mode: 'normal', clientVersion: '9.8.7' } }),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.equal(currentHeroAvailable(upgraded, { conf_id: 104001 }), false)
        assert.equal(currentTaskAvailable(upgraded, 214002), false)
        assert.equal(currentTaskAvailable(upgraded, 106001), true)
        assert.throws(
            () => currentTaskAvailable(upgraded, 987654321),
            (e) => e.code === ErrorCode.TaskConfFail,
        )
        const repairState = {
            worldObjects: { '100:2610017': { obj_id: 2610017, complete: true, claims: { repair: { id: 10121 } } } },
        }
        const beforeRepair = structuredClone(repairState.worldObjects)
        repairSavedWorldRepairs(upgraded, repairState)
        assert.equal(isCurrentSavedWorldObject(upgraded, repairState, '100:2610017'), false)
        assert.deepEqual(repairState.worldObjects, beforeRepair)
        const saved = { pets: [{ config_id: 500189, guid: '500189' }] },
            wire = petModelPresentation(upgraded, saved, { pet_infos: { pets: saved.pets } })
        assert.equal(wire.pet_infos.pets.length, 0)
        assert.equal(saved.pets.length, 1, 'projection must retain the original saved asset')
        const retiredBuilding = buildingPolicy.source.identities.find((r) => !base.find('home_building', r.id))
        assert.equal(homeBuildingAvailability(upgraded, retiredBuilding.id).available, false)
        assert.equal(
            compileItemShortcutCompatibility(upgraded.get('common_item')).retired(shortcutPolicy.retiredIds[0]),
            true,
        )
        const wheel = projectSavedSocialWheel(upgraded, { catalogVersion: '9.8.7/arbitrary-package' }, [
            { id: 37, slot: 1 },
        ])
        assert.deepEqual(wheel.slots, [{ id: 37, slot: 1 }])
        assert.equal(wheel.needsWrite, false)
        const sample = offsets.plays.find((r) => r.objects.length && base.find('playable', r.id))
        const tuple = sample.objects[0]
        assert.deepEqual(currentPlayableObjectOffset(upgraded, sample.id, tuple[0]), {
            x: tuple[1],
            y: tuple[2],
            z: tuple[3],
        })
        assert.throws(
            () => currentPlayableObjectOffset(upgraded, 90000001, 0),
            (e) => e.code === ErrorCode.GameConfig,
            'an actual missing asset still has an explicit error',
        )
        assert(warnings.some((s) => s.includes('source-catalogue-changed')))
    } finally {
        new GachaArtwork()
        configureSourceDiagnostics(cfg, { warn() {} })
    }
})

test('an existing save with a future build marker logs in through the current schema without rewriting its provenance', () => {
    const f = petModelFixture('future-build-marker-login')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.starterProfile.clientVersion = '9.8.7.65'
        })
        const packets = f.call('EnterGame', { open_id: f.name }, {})
        assert(packets.some((p) => p.id === 5001))
        assert.equal(f.state().starterProfile.clientVersion, '9.8.7.65')
        assert.equal(f.state().starterProfile.mode, 'normal')
    } finally {
        f.store.close()
    }
})
