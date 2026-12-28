# Collection and Production Multiplier Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the existing GM collection multiplier to home/world collection buildings, ranch materials, and farm harvests, including currencies while excluding home experience.

**Architecture:** Keep one config switch (`enabled`/`multiplier`) and broaden the shared reward-scaling helper to material (including seed) and currency rows. Apply it once at each final grant boundary; keep stored base amounts, generation clocks, random selection, and bonus counters unchanged. Farm seeds redirected into the seed box are scaled at receipt.

**Tech Stack:** Node.js ESM, node:test, SQLite-backed game fixtures, vanilla JS/HTML admin UI.

**Spec:** `docs/superpowers/specs/2026-12-28-collection-material-multiplier-design.md`

## Global Constraints

- Excluded: home experience `itemtype 10, itemid 1003`; pet eggs `itemtype 14`; workshop/cooking/accessory production.
- Included: `itemtype 3` (materials and seeds) and `itemtype 10` except `1003`.
- Reuse `configs/world-collection-multiplier.json`; no new config fields.
- One scaling application per final grant; do not modify stored base drops or arrays in place.

## Review Focus

- A grant path calls the helper twice (generation plus claim) for farm/ranch/collection.
- Farm returned seeds are auto-stored into the seed box and bypass the warehouse claim.
- Stored currency is scaled while home experience `10:1003` stays unchanged.
- Ranch direct pickup and ranch warehouse claim both scale, but auto-storage does not.
- Home/world collection single and aggregate claims share one scaling point and preserve egg GUIDs.

---

### Task 1: Shared reward contract

**Files:** `src/world-collection-multiplier-settings.js`, `src/handlers/world-objects.js`, `test/world-collection-multiplier.test.js`

- [ ] Update the pure RED test: scale `type3`, `type10` currency, leave `type10:1003` and other types unchanged, return original array at multiplier 1.
- [ ] Run `node test/world-collection-multiplier.test.js`; expect pure test failure.
- [ ] Replace the old scaling helper with `scaleMaterialRewards(rewards, multiplier = activeWorldCollectionMultiplier())`; update wild handler import/call.
- [ ] Re-run world test and commit.

### Task 2: Collection building claims

**Files:** `src/collection-claims.js`, new `test/material-output-multiplier.test.js`

- [ ] Add real home-collection claim test with material, element currency, home XP, and egg; expect only material/currency multiplied.
- [ ] Run test; expect RED.
- [ ] Scale each single-item array passed to `grantRewards` in `claimCollectionStock` for normal and detached rows.
- [ ] Run feature and collection tests; commit.

### Task 3: Ranch claims

**Files:** `src/ranch-claims.js`, `src/handlers/ranch.js`, new test file.

- [ ] Add real direct ranch pickup test (material × multiplier) and storage claim test (material and coin × multiplier, home XP unchanged).
- [ ] Run test; expect RED.
- [ ] Wrap final grant arrays in `pickRanchDrops` and `RanchGetStoreReward` with `scaleMaterialRewards`.
- [ ] Run feature and ranch tests; commit.

### Task 4: Farm harvests and seeds

**Files:** `src/handlers/farming.js`, `src/farm-storage.js`, new test file.

- [ ] Add manual harvest test with returned seed (crop and seed × multiplier, home XP unchanged).
- [ ] Add pet-harvest test: warehouse crops scale at claim; with auto-receive seeds enabled returned seeds scale immediately in the seed box.
- [ ] Run tests; expect RED.
- [ ] Scale manual `FieldHarvest` grant in `harvestField`; scale farm warehouse items in `claimFarmStorage`; scale seeds only when successful auto-store in `storeFarmHarvest`.
- [ ] Run feature and farm tests; commit.

### Task 5: UI copy, docs, verification, installation

**Files:** `web/index.html`, `web/app.js`, `README.md`, `docs/采集与产出倍率功能日志.md`, `test/world-collection-multiplier.test.js`

- [ ] Update heading, labels, preview/status text to `采集与产出倍数`, documenting materials+seeds+currencies and home XP exclusion.
- [ ] Update README and write feature log.
- [ ] Run formatting, syntax checks, 9-file local regression plus new feature test, upstream baseline comparison for affected suites.
- [ ] Update/browser smoke test for new UI text and persistence.
- [ ] Commit, fresh review, build release, back up target, install, verify hashes, write `更新纪录` manifest/report.
