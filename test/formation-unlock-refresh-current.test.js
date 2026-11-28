import test from 'node:test'
import assert from 'node:assert/strict'
import { naturalPointFixture } from './world-point-activation-current-fixture.js'

test('current system4 unlock refreshes the native cached formation button after10600, even with a warm delta cache', () => {
    const f = naturalPointFixture('formation-unlock-refresh')
    try {
        assert.equal(f.tables.find('system_unlock', 4).unlockCondi, '12045#106009#10')
        assert(f.state().player.basic_info.lock_system.includes(4))
        let locked = true,
            visible = false,
            refreshedAfterUnlock = 0
        const consume = (packets) => {
            for (const packet of packets) {
                if (packet.id === 10600) {
                    const data = f.decode([packet], packet.id)
                    if (data.unlock_id.includes(4)) locked = false
                    // ModuleHero.RegisterListeners has no system-unlock listener:
                    // changing this flag alone cannot re-evaluate its binder.
                }
                if (packet.id === 5008) {
                    const data = f.decode([packet], packet.id)
                    if (data.heros_info) {
                        visible = !locked // ModuleHero.CheckBtnFormation in normal world100.
                        if (!locked) refreshedAfterUnlock++
                    }
                }
            }
        }
        // Trusted leaf checkpoint: completion of the exact current table node.
        // No full prelude replay, hero grant, guide result or forced UI state.
        const guides = structuredClone(f.state().player.guide_infos)
        const heroes = structuredClone(f.state().player.heros_info)
        const groups = structuredClone(f.state().player.group_mgrs)
        f.edit((state) => state.tasks.push({ task_id: 106009, nodes: [], finish_nodes: [10] }))
        const packets = f.call('GetRechargePopupData', {})
        consume(packets)
        assert.equal(locked, false)
        assert.equal(visible, true)
        assert.equal(refreshedAfterUnlock, 1)
        const unlock = packets.findIndex((packet) => packet.id === 10600)
        const refresh = packets.findIndex(
            (packet, index) => index > unlock && packet.id === 5008 && f.decode([packet], 5008).heros_info,
        )
        assert(refresh > unlock)
        assert.deepEqual(f.state().player.heros_info, heroes)
        assert.deepEqual(f.state().player.group_mgrs, groups)
        assert.deepEqual(f.state().player.guide_infos, guides)
        consume(f.call('GetRechargePopupData', {}))
        assert.equal(refreshedAfterUnlock, 1, 'no repeated unlock or forced metadata flood')
        assert(!f.state().player.basic_info.lock_system.includes(4))
    } finally {
        f.store.close()
    }
})
