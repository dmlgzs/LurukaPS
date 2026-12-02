import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { group } from '../src/handlers/common.js'

export function npc501Fixture(openId) {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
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
    const duel = tables.find('kibo_duel', 501)
    const prepare = () => {
        const used = new Set(
            duel.kiboList
                .split('|')
                .map(Number)
                .map((id) => tables.find('trial_pet', id).trialPet),
        )
        const ids = duel.kiboLockList
            .split('|')
            .map(Number)
            .filter((id) => !used.has(id))
            .slice(0, 8 - used.size)
        call('GMCommands', { cmds: ids.map((id) => ({ command: Buffer.from(`give 5 ${id} 1`).toString('base64') })) })
        call('KiboDuelGetGroup', { u32: duel.id })
        const formation = structuredClone(state().kiboDuelGroups[0])
        assert.equal(formation.pet_guids.length, 8)
        assert(
            formation.pet_guids.every((p) => p.id !== '0'),
            'actual501 needs three preset trials plus five eligible owned pets',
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
        const actor = Object.values(state().combat.npcDuel.actors).find((a) => a.camp === 1 && a.config_id === 500134)
        assert(actor, 'trial preset500135 must resolve to the observed config500134')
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
            return store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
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
