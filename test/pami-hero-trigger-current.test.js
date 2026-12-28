import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { GachaCatalog } from '../src/gacha.js'
import { grantRewards } from '../src/rewards.js'
import { preparedSystemAccess } from '../src/system-access.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { committedPlayer } from './helpers/committed-player.js'

function deliveries(f, packets) {
    return packets
        .filter((p) => p.id === 9970)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(9970).rsp, p.payload).mail_tab)
        .flatMap((tab) => tab.contents)
}
function failNotice(f, fn, id = 9970) {
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (name, ...args) {
            if (name === this.byId.get(id).rsp) throw Error('notice rollback')
            return encode.call(this, name, ...args)
        }
        assert.throws(fn, /notice rollback/)
    } finally {
        f.protocol.encode = encode
    }
}
test('9701 acquisition at level zero waits for level one before publishing the first Pami letter', () => {
    const f = petModelFixture('pami-first-draw-current')
    try {
        const itemid = new GachaCatalog(f.tables).types.get(1).costItem
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            f.game.systemUnlocks.prepare(s)
            grantRewards(f.tables, s, [{ itemtype: 3, itemid, itemnum: 2 }])
        })
        f.call('GetRechargePopupData')
        assert.equal(preparedSystemAccess(f.tables, f.state(), 61), true)
        const draw = () => f.call('GachaDraw', { pool_id: 1001, draw_count: 1 })
        const packets = draw()
        const result = f.protocol.decode(f.protocol.byId.get(9701).rsp, packets.find((p) => p.id === 9701).payload)
            .gacha_results[0].main_item
        assert(result.first_get && result.item_type === 1)
        const topicIndex = packets.findIndex((p) => p.id === 6215)
        assert(topicIndex >= 0 && topicIndex < packets.findIndex((p) => p.id === 9701))
        const topics = f.protocol.decode(f.protocol.byId.get(6215).rsp, packets[topicIndex].payload).storys
        assert(topics.some((row) => row.heor_id === result.item_id))
        const first = f.tables.get('pami_letter_list').find((row) => row.condition === '13000#' + result.item_id + '#1')
        assert(first)
        assert(!deliveries(f, packets).some((x) => x.mail_id === first.id))
        const target = () => f.state().player.heros_info.heros.find((h) => h.conf_id === result.item_id)
        assert.equal(target().favorability_lv, 0)
        const gift = f.tables.get('hero_favorability_gift').find((row) => row.normalValue >= 200)
        const points = String(gift.favourHero).split('|').includes(String(result.item_id))
            ? gift.favourValue
            : gift.normalValue
        const count = Math.ceil(
            f.tables.get('hero_favorability_exp').find((r) => !r.favorabilityLevel).favorabilityExp / points,
        )
        f.store.transact(f.session.id, 0, (s) =>
            grantRewards(f.tables, s, [{ itemtype: 3, itemid: gift.id, itemnum: count }]),
        )
        const raise = () =>
            f.call('SendHeroGift', { heroId: result.item_id, item_type: 110, item_id: gift.id, num: count })
        const before = structuredClone(f.state())
        failNotice(f, raise)
        assert.deepEqual(f.state(), before)
        const mail = deliveries(f, raise()).find((x) => x.mail_id === first.id)
        assert.equal(target().favorability_lv, 1)
        assert.equal(mail.latest_read, false)
        assert.equal(mail.reply[0].text_id, first.firstId)
        assert.deepEqual(deliveries(f, draw()), [])
    } finally {
        f.store.close()
    }
})

function prepareFight(f, level) {
    f.store.transact(f.session.id, 0, (s) => {
        qualifyCurrentCombatWorld(f.tables, s)
        f.game.systemUnlocks.prepare(s)
        fundCurrentCombatActors(f.tables, s, { heroes: [107002] })
        const m = s.player.group_mgrs.find((x) => x.type === 1),
            g = m.groups.find((x) => x.id === m.cur_group)
        const partner = s.player.heros_info.heros.find((h) => h.conf_id === 107002)
        g.heros = [
            { hero_id: g.control, pet_id: '0' },
            { hero_id: partner.guid, pet_id: '0' },
        ]
        partner.favorability_lv = level
        partner.favorability_exp =
            f.tables.get('hero_favorability_exp').find((r) => r.favorabilityLevel === level).favorabilityExp - 1
    })
    f.call('GetRechargePopupData')
    const text = f.tables.find('pami_letter_text', 1138101)
    const reply = f.tables.get('pami_letter_reply').find((r) => r.teamId === text.teamId && !r.textId)
    f.call('PamiMailChoose', { text_id: text.id, reply_id: reply.id })
    const objectId = 4500033,
        enemy = ((3n << 56n) | BigInt(objectId)).toString()
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.call('MapLoadFinish')
    const m = f.state().player.group_mgrs.find((x) => x.type === 1),
        hero = m.groups.find((x) => x.id === m.cur_group).control
    const pos = new WorldObjectCatalog(f.tables).object(100, objectId).pos
    f.call('StateUpdate', { move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos, angle: 0 } }] } })
    f.call('TryCreateWorldObj', { objs: [enemy] })
    const hp = enemyDefinition(f.tables, f.state(), enemy).max_hp
    const hit = () =>
        f.call('BattleInfoReduce', {
            base_time: String(f.game.clock() * 1000),
            uint64_dic: [hero, enemy],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -hp, dmg_inc_id: 1 } }],
        })
    return hit
}

test('10705 world favor level-up admits the next letter once and rolls back with the hit', () => {
    const f = petModelFixture('pami-fight-level-current')
    try {
        const hit = prepareFight(f, 2)
        const before = structuredClone(f.state())
        assert(before.pamiMail.letters[11381].completed_at)
        assert(!before.pamiMail.letters[11382])
        failNotice(f, hit)
        assert.deepEqual(f.state(), before)
        const packets = hit()
        assert.equal(f.state().player.heros_info.heros.find((h) => h.conf_id === 107002).favorability_lv, 3)
        const sync = packets
            .filter((p) => p.id === 10006)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).heros)
        const base = sync.find((r) => r.hero_conf_id === 107002).modules.find((m) => m.module_type === 0).sub_modules[0]
            .attrs.attrs
        assert.equal(Number(base.find((a) => a.attr_id === 2005).attr_val), 55)
        assert.equal(deliveries(f, packets).filter((x) => x.mail_id === 11382).length, 1)
        assert.equal(committedPlayer(f.store, f.session.id).persisted.pamiMail.letters[11382].latest_read, false)
        assert.deepEqual(deliveries(f, hit()), [])
    } finally {
        f.store.close()
    }
})

test('10705 final favor level publishes journey and achievement progress with the kill', () => {
    const f = petModelFixture('fight-favor-targets-current')
    try {
        const hit = prepareFight(f, 9)
        const before = structuredClone(f.state())
        assert(!before.journey.targets[4050204]?.complete)
        assert(!before.achievements.entries[4010010]?.finishTime)
        failNotice(f, hit, 11880)
        assert.deepEqual(f.state(), before)
        const packets = hit()
        const rows = (frames, id) =>
            frames.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
        assert.equal(f.state().player.heros_info.heros.find((h) => h.conf_id === 107002).favorability_lv, 10)
        const sync = rows(packets, 11880)
        assert.equal(sync.length, 1)
        const earned = sync.flatMap((p) => p.journey_target).find((t) => t.target_id === 4050204)
        assert.equal(earned?.target_reward_status, 1)
        assert.equal(earned.target_progress[0].condition_val, 1)
        const achievements = rows(packets, 9900)
            .flatMap((p) => p.achievements)
            .filter((a) => [4010010, 4010011, 4010012].includes(a.id))
        assert.equal(achievements.length, 3)
        assert(achievements.every((a) => a.count[0] === 1))
        const finished = (frames) => rows(frames, 9901).filter((a) => a.id === 4010010)
        assert.equal(finished(packets).length, 1)
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert(saved.journey.targets[4050204].complete)
        assert(saved.achievements.entries[4010010].finishTime > 0)
        assert.equal(finished(hit()).length, 0)
    } finally {
        f.store.close()
    }
})
