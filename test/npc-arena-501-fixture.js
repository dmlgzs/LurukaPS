import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { group } from '../src/handlers/common.js'
import { savedRow } from './helpers/committed-player.js'

export function npcArenaFixture(openId, duelId = 501, storeOptions) {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:', storeOptions)
    let nowMs = 1800000000000,
        sequence = 1,
        session = {}
    const game = new Game(protocol, store, tables, { clock: () => Math.floor(nowMs / 1000), arenaClockMs: () => nowMs })
    const state = () => store.load(session.id).state
    const call = (name, request = {}) => {
        const entry = protocol.byName.get(name.startsWith('SCProto') ? name : 'CSProto' + name)
        assert(entry, 'missing current protocol ' + name)
        return game.dispatch(session, {
            id: entry.id,
            seq: sequence++,
            payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
        })
    }
    const decode = (packets, name) => {
        const entry = protocol.byName.get(name)
        return packets.filter((p) => p.id === entry.id).map((p) => protocol.decode(entry.rsp, p.payload))
    }
    const clocks = (packets) => decode(packets, 'SCProtoPausableClockSync').filter((p) => p.name === 'campaign')
    const duel = tables.find('kibo_duel', duelId)
    const prepare = () => {
        const used = new Set(
            duel.kiboList
                .split('|')
                .filter(Boolean)
                .map(Number)
                .map((id) => tables.find('trial_pet', id).trialPet),
        )
        const ids = (duel.kiboLockList || duel.enemy)
            .split('|')
            .map(Number)
            .filter((id) => !used.has(id))
            .slice(0, 8 - used.size)
        call('GMCommands', { cmds: ids.map((id) => ({ command: Buffer.from(`give 5 ${id} 1`).toString('base64') })) })
        call('KiboDuelGetGroup', { u32: duel.id })
        const formation = structuredClone(state().kiboDuelGroups[0])
        // Ordinary NPCs use the selected editor preset, not the locked projection.
        if (!duel.kiboLock && duel.levelType === 0)
            formation.slot = state().player.group_mgrs.find((manager) => manager.type === 6).cur_group
        const selected = new Set(formation.pet_guids.filter((pet) => !pet.is_trial).map((pet) => pet.id))
        const owned = state().pets.filter((pet) => !selected.has(pet.guid))
        for (const slot of formation.pet_guids)
            if (slot.id === '0') {
                const pet = owned.shift()
                assert(pet, 'fixture grants enough model-backed owned pets')
                Object.assign(slot, { id: String(pet.guid), is_trial: false })
            }
        assert.equal(formation.pet_guids.length, 8)
        assert(
            formation.pet_guids.every((p) => p.id !== '0'),
            'current arena needs eight populated trial/owned slots',
        )
        call('KiboDuelGroupChange', { type: 6, group: formation })
    }
    const borrowMovement = () => {
        const s = state(),
            control = group(s).control
        assert(control && control !== '0', 'fixture main control must exist')
        const packets = call('StateUpdate', {
            move_msg: {
                map_id: s.world.map_id,
                move: [{ uuid: control, info: { pos: s.world.pos, angle: s.world.angle ?? 0 } }],
            },
        })
        assert(decode(packets, 'CSProtoStateUpdateBC').length > 0, 'trusted movement must actually be accepted')
        assert(store.pending.has(session.id))
    }
    const ready = () => {
        //9596 is the actual captured current sender.9509 uses the same
        // existing syncLoadedNpcArena producer, not another test matrix.
        call('MultiCampaignPlayerLoaded')
        assert.equal(state().combat.npcDuel.require_entry_report, false)
        call('MultiCampaignPlayerLoadFinish')
        const current = state()
        const actor = Object.values(current.combat.npcDuel.actors).find(
            (a) =>
                a.camp === 1 && (duelId === 501 ? a.config_id === 500134 : a.source_guid === current.kiboDuelFirstGuid),
        )
        assert(actor, 'selected preset must resolve to a current arena actor')
        call('KiboDuelArenaSetFirstReq', { pet_guid: actor.source_guid })
        call('KiboDuelArenaFirstConfirmReq')
        assert.equal(state().multiCampaign.arena_status, 6)
        const run = state().combat.npcDuel
        assert(run.intro_until > nowMs / 1000, 'real intro must not be bypassed')
        nowMs = Math.ceil(run.intro_until * 1000)
        return game.tickArena(session.id, session)
    }
    call('EnterGame', { open_id: openId })
    return {
        tables,
        protocol,
        store,
        game,
        duel,
        state,
        call,
        decode,
        clocks,
        prepare,
        borrowMovement,
        ready,
        get session() {
            return session
        },
        get nowMs() {
            return nowMs
        },
        advance(ms) {
            nowMs += ms
        },
        tick() {
            return game.tickArena(session.id, session)
        },
        sql() {
            return savedRow(store, session.id)
        },
        sequences() {
            return store.db.prepare('SELECT name,value FROM sequences ORDER BY name').all()
        },
        coldLogin() {
            session = {}
            return call('EnterGame', { open_id: openId, reconnect: true })
        },
        close() {
            store.close()
        },
    }
}

export function npc501Fixture(openId, storeOptions) {
    return npcArenaFixture(openId, 501, storeOptions)
}
