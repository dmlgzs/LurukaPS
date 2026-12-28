import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { currentBattleFsmTrialAdmission } from '../src/current-battle-fsm-trials.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { createPets } from '../src/pets.js'
import { syncBattle } from '../src/battle.js'

test('current calamity dungeon inherits its zero-map child task target for the declared FSM trial switch without borrowing another run', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-dungeon-fsm-trial-')), 'private.sqlite'),
        store = new Store(file),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        boss = ((3n << 56n) | 1500000n).toString()
    let seq = 1
    const call = (name, r = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, r) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        owned = () =>
            structuredClone({
                pets: state().pets,
                bag: state().player.sbag_infos,
                heroes: state().player.heros_info.heros.map(({ trial_pet, ...hero }) => hero),
                nextPet: state().nextPetSequence,
            }),
        encode = protocol.encode
    try {
        call('EnterGame', { open_id: 'current-calamity-fsm-trial' })
        const graphs = new TaskGraphs(tables),
            parent = graphs.get(106022)
        store.transact(session.id, 0, (s) => {
            // One legitimate reserve pet proves trial publication does not
            // recompute/transmit the whole owned collection on each FSM loop.
            createPets(tables, s, tables.find('pet_customized', 621401).petId, 1)
            // Trusted real parent checkpoint; entry, child task, initial trial
            // formation, presence and the later switch use actual requests.
            s.tasks = [
                {
                    task_id: 106022,
                    start_time: 1800000000,
                    nodes: [{ ...makeNode(parent, 10, s), client_before: true }],
                    finish_nodes: [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((id) => parent.nodes.has(id)),
                    reward_nodes: [],
                    client_trace: true,
                },
            ]
            s.taskRecords = tables
                .get('task')
                .filter((t) => t.type === 1 && t.id < 106022)
                .map((t) => ({ task_id: t.id, count: 1 }))
            s.taskEpochs[106022] = 1
            s.taskSceneReceipts['106022:1:10'] = true
            delete s.pendingTaskScene
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 10054)))
        })
        call('CampaignCreate', { group_id: 203, difficulty: 1 })
        assert.equal(state().world.map_id, 6214)
        const initial = call('TrialGroupChange', { open: true, trial_id: 621401 })
        assert(
            initial.findIndex((p) => p.id === protocol.byName.get('CSProtoTrialDatas').id) <
                initial.findIndex((p) => p.id === 5987),
            'initial scene-loading consumer needs actors before its ACK',
        )
        call('MultiCampaignPlayerLoaded')
        call('TaskClientBefore', { task_id: 500030, node_id: 2 })
        call('TryCreateWorldObj', { objs: [boss] })
        const condition = graphs.get(500030).nodes.get(2).__type_TaskConditionNodeData
            .conditionList[0].__type_TaskConditionBaseData
        assert.equal(condition.mapData.sceneId, 0)
        assert.equal(condition.__type_TaskCondBattleTriggerData.npcId, 1500000)
        assert.equal(state().worldObjectAoi.agents[boss].active, true)
        const admission = currentBattleFsmTrialAdmission(tables, state(), 621402)
        assert(admission, 'current dungeon_task owns this scene-local map0 target and its published FSM')
        assert.equal(admission.source, 'battle-fsm')
        assert.equal(admission.taskId, 106022)
        assert.equal(admission.battleFsmSource.taskId, 500030)
        assert.equal(admission.battleFsmSource.battleFsmType, 40008301)
        for (const invalidate of [
            (s) => {
                delete s.storyCampaign
            },
            (s) => {
                s.storyCampaign.task_ids = []
            },
            (s) => {
                s.storyCampaign.instance_id++
            },
            (s) => {
                s.tasks.find((t) => t.task_id === 500030).nodes[0].client_before = false
            },
        ]) {
            const s = structuredClone(state())
            invalidate(s)
            assert.equal(currentBattleFsmTrialAdmission(tables, s, 621402), null)
        }
        const assets = owned(),
            before = structuredClone(state()),
            disk = sql(),
            type = protocol.byName.get('CSProtoTrialDatas').rsp
        protocol.encode = function (name, ...args) {
            if (name === type) throw Error('calamity-trial-codec')
            return encode.call(this, name, ...args)
        }
        assert.throws(() => call('TrialGroupChange', { open: true, trial_id: 621402 }), /calamity-trial-codec/)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        protocol.encode = encode
        const packets = call('TrialGroupChange', { open: true, trial_id: 621402 }),
            trial = state().trialGroup,
            pet = trial.pets.find((p) => Number((BigInt(p.guid) >> 32n) & 0xffffffn) === 621402),
            manager = activeFormationManager(state()),
            group = manager.groups.find((g) => g.id === manager.cur_group)
        const reserve = state().pets.find((p) => !p.hero_id || p.hero_id === '0')
        assert(reserve)
        const attributes = protocol.decode(
            protocol.byName.get('CSProtoHeroAttrInfoSync').rsp,
            packets.find((p) => p.id === 10006).payload,
        ).heros
        assert(
            !attributes.some((actor) => actor.hero_guid === reserve.guid),
            'trial refresh excludes reserve pet attributes',
        )
        const full = []
        syncBattle({ tables, state: structuredClone(state()), push: (name, value) => full.push({ name, value }) })
        const complete = full.find((p) => p.name === 'CSProtoHeroAttrInfoSync').value.heros
        assert(
            complete.some((actor) => actor.hero_guid === reserve.guid),
            'default full login/recovery sync remains complete',
        )
        for (const actor of attributes)
            assert.deepEqual(
                actor,
                protocol.decode(
                    protocol.byName.get('CSProtoHeroAttrInfoSync').rsp,
                    protocol.encode(protocol.byName.get('CSProtoHeroAttrInfoSync').rsp, {
                        heros: [complete.find((row) => row.hero_guid === actor.hero_guid)],
                    }),
                ).heros[0],
                'scoped actor retains the full attributes and skills',
            )
        assert.equal(trial.current_group_id, 621402)
        assert.equal(trial.current_source, 'battle-fsm')
        assert.equal(trial.task_id, 106022)
        assert(pet && pet.config_id === tables.find('pet_customized', 621402).petId)
        assert(group.heros.some((h) => h.pet_id === pet.guid && h.hero_id === pet.hero_id))
        assert.equal(pet.guid, trial.heroes.find((h) => h.guid === pet.hero_id).trial_pet)
        assert(packets.some((p) => p.id === 5987))
        assert(packets.some((p) => p.id === protocol.byName.get('CSProtoTrialDatas').id))
        const ack = packets.findIndex((p) => p.id === 5987),
            actors = packets.findIndex((p) => p.id === protocol.byName.get('CSProtoTrialDatas').id)
        assert(ack >= 0 && actors > ack, 'battle FSM ignores main-control readiness before its request callback')
        let requested = false,
            ready = false
        const definitions = new Set()
        for (const packet of packets) {
            if (packet.id === 5987) requested = true
            const value = protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)
            if (packet.id === protocol.byName.get('CSProtoTrialDatas').id)
                for (const actor of [...value.trial_heros, ...value.trial_pets]) definitions.add(actor.guid)
            if (packet.id === protocol.byName.get('CSProtoSyncPlayerData').id)
                for (const manager of value.group_mgrs ?? [])
                    for (const g of manager.groups ?? [])
                        if (
                            g.id === 0 &&
                            g.heros.some((slot) => slot.pet_id === pet.guid) &&
                            definitions.has(g.control) &&
                            definitions.has(pet.guid) &&
                            requested
                        )
                            ready = true
        }
        assert(ready, 'current request-complete then formation-ready consumer reaches the FSM completion gate')
        assert.deepEqual(owned(), assets)
        assert.equal(state().combat.entities[boss].hp, before.combat.entities[boss].hp)
        const petGuid = pet.guid
        const repeated = call('TrialGroupChange', { open: true, trial_id: 621402 })
        assert(repeated.findIndex((p) => p.id === 5987) < repeated.findIndex((p) => p.id === 5988))
        assert(
            repeated.some((p) => p.id === 5988),
            'repeat still publishes actors for a cold requesting consumer',
        )
        assert(
            !protocol
                .decode(
                    protocol.byName.get('CSProtoHeroAttrInfoSync').rsp,
                    repeated.find((p) => p.id === 10006).payload,
                )
                .heros.some((actor) => actor.hero_guid === reserve.guid),
        )
        assert.equal(state().trialGroup.pets.filter((p) => p.guid === petGuid).length, 1)
        assert.deepEqual(owned(), assets)
        const closed = call('TrialGroupChange', { open: false, trial_id: 0 }),
            restored = activeFormationManager(state()),
            restoredGroup = restored.groups.find((g) => g.id === restored.cur_group),
            restoredAttrs = protocol.decode(
                protocol.byName.get('CSProtoHeroAttrInfoSync').rsp,
                closed.find((p) => p.id === 10006).payload,
            ).heros
        assert.equal(state().trialGroup, undefined)
        assert(restoredAttrs.some((actor) => actor.hero_guid === restoredGroup.control))
        assert(!restoredAttrs.some((actor) => actor.hero_guid === reserve.guid))
        assert.deepEqual(owned(), assets)
    } finally {
        protocol.encode = encode
        store.close()
    }
})
