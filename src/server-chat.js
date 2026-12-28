import { chatBubbleSnapshot } from './chat-cosmetics.js'

// Local notices share the entry-world sender and are delivered only to the
// requesting connection; callers must not persist or broadcast them.
export function serverChatNotice(tables, state, message, now) {
    const room = Number.isInteger(state.chatWorldRoom) && state.chatWorldRoom > 0 ? state.chatWorldRoom : 1,
        basicInfo = state.player.basic_info,
        bubble = chatBubbleSnapshot(tables, {}).use_bubble
    return {
        target: { tid: String(room), chat_type: 2 },
        chat: {
            msg: message,
            time: now,
            type: 0,
            player_id: 0,
            order: now,
            basic_info: {
                id: 0,
                zone_id: basicInfo.zone_id ?? 1,
                name: 'RGltb2xl',
                sex: 2,
                birth: 0,
                lv: 80,
                stand_plates: { profile: 10114, profile_frame: 10231 },
            },
            extra_info: '',
            bubbleId: bubble,
            language: basicInfo.language ?? 1,
        },
    }
}
