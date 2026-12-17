import { recordStoryCampaignStoryReceipt } from '../story-campaign-story-receipts.js'
import { settleStoryCampaignStory } from './story-campaign.js'
import { ensure } from './common.js'
import { registerStoryBattle } from '../story-battle.js'
import { setHistoryRow, readDraftField } from '../dirty-rows.js'
import { flushTaskSyncAfterStories } from '../tasks.js'
export function registerStory(on, tables) {
    registerStoryBattle(on, tables)
    on('SetStoryId', (c, r) => {
        const config = c.tables.find('story', r.story_id)
        ensure(config, 'Unknown story')
        const type = r.story_type ?? 0
        ensure(Number.isInteger(type) && type >= 0 && type <= 4, 'Unknown story type')
        const map = typeof config.mapId === 'number' ? config.mapId : config.mapId_id
        ensure(!map || map === c.state.world.map_id, 'Story belongs to another map')
        const ids = readDraftField(c.state, 'storyIds') ?? []
        if (!readDraftField(c.state, 'storyIds')) c.state.storyIds = ids
        if (!ids.includes(r.story_id)) setHistoryRow(c.state, 'storyIds', ids.length, r.story_id)
        const watches = readDraftField(c.state, 'storyWatches') ?? {}
        if (!readDraftField(c.state, 'storyWatches')) c.state.storyWatches = watches
        const key = `${r.story_id}:${type}:${r.tag || 0}`,
            old = watches[key]
        setHistoryRow(c.state, 'storyWatches', key, {
            story_id: r.story_id,
            story_type: type,
            tag: r.tag || 0,
            first_time: old?.first_time ?? c.now,
            last_time: c.now,
            full_watch: !!old?.full_watch || !r.is_skip,
            click_count: r.param || 0,
        })
        recordStoryCampaignStoryReceipt(c, r)
        c.push('CSProtoStorySync', { infos: { infos: [r.story_id] } })
        flushTaskSyncAfterStories(c.tables, c.state, (snapshot) => c.push('CSProtoTaskSync', snapshot))
        settleStoryCampaignStory(c)
        return { u32: r.story_id }
    })
}
