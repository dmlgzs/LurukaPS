import { ensure } from './common.js'
import { publicProfile } from '../public-profile.js'
import { ErrorCode } from '../error-codes.js'
import { isChatMuted, legacyChatBans, chatRoutingInfo } from '../chat-shields.js'
import { selectedChatBubble } from '../chat-cosmetics.js'
import { prepareChatEmojiUseDetails } from '../chat-emoji.js'
import { privateHistory, visibleConversation, reopenConversation, deleteConversation } from '../chat-conversations.js'
import { recordAcceptedChatBehavior } from '../chat-behavior-progress.js'
import { recordAcceptedSpecialMeme } from '../chat-special-meme-progress.js'
function peerId(value) {
    const id = Number(value)
    ensure(Number.isInteger(id) && id > 0 && id <= 0xffffffff, 'Invalid chat recipient')
    return id
}
export function chatSnapshots(store, state, id) {
    const peers = store
        .chatPeers(id)
        .filter((peer) => visibleConversation(state, peer, store.chatHistory(id, peer, 1).at(-1)?.order ?? 0))
    return {
        list: {
            info: peers.map((peer) => ({
                id: peer,
                chats: isChatMuted(state, peer) ? [] : privateHistory(store, state, id, peer, 1),
                read_order: state.chatReads?.[peer] ?? 0,
            })),
        },
        counts: {
            msg_list: peers.map((peer) => ({
                id: peer,
                cnt: isChatMuted(state, peer) ? 0 : store.chatUnread(id, peer, state.chatReads?.[peer] ?? 0),
            })),
        },
    }
}
export function registerChat(on, store, { runGM } = {}) {
    on('ChatRoomNum', (c, r) => {
        ensure(r.chat_type === 2, 'Room numbers are for world chat')
        return { chat_type: 2, count: store.maxWorldChatRoom() }
    })
    on('ChatWorldJoin', (c, r) => {
        const room = peerId(r.sysId)
        ensure(room <= store.maxWorldChatRoom(), 'World chat room does not exist')
        c.state.chatWorldRoom = room
        c.pushBefore('CSProtoChatRoomSync', { chat_type: 2, sysId: String(room) })
        return {}
    })
    // Reading a conversation needs nothing from the other player's save, which
    // has to be decoded whole while they are offline.
    const exists = (id) => ensure(store.hasPlayer(id), 'Chat recipient not found', ErrorCode.InvalidTarget)
    const route = (id) => {
        exists(id)
        return chatRoutingInfo(store, id)
    }
    const history = (c, id) => {
        const peer = peerId(id)
        exists(peer)
        return {
            id: peer,
            chats: isChatMuted(c.state, peer) ? [] : privateHistory(store, c.state, c.id, peer),
            read_order: c.state.chatReads?.[peer] ?? 0,
        }
    }
    on('AddChat', (c, r) => {
        const type = r.target?.chat_type ?? 0
        ensure([0, 1, 2, 3].includes(type), 'Unknown chat channel')
        const bytes = Buffer.from(r.msg ?? '', 'base64'),
            extra = Buffer.from(r.extra_info ?? '', 'base64')
        ensure(bytes.length > 0 && bytes.length <= 4096 && extra.length <= 8192, 'Invalid chat size')
        ensure([0, 1, 2].includes(r.type ?? 0), 'Unknown chat content type')
        let text
        if ((r.type ?? 0) === 0) {
            try {
                text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
            } catch {
                ensure(false, 'Chat text is not UTF-8')
            }
            ensure(text.trim().length > 0 && !text.includes('\0'), 'Empty/invalid chat text')
        }
        if (type === 2 && text?.startsWith('/')) {
            ensure(runGM, 'GM command handler unavailable')
            runGM(c, text.slice(1))
            return { ban_time: 0 }
        }
        let target = String(r.target?.tid ?? '0'),
            recipients = [],
            broadcast
        if (type === 0) {
            const peer = peerId(target),
                state = route(peer)
            ensure(!state.banInvalid, 'Recipient blacklist state is unavailable', ErrorCode.GameConfig)
            ensure(!state.bans.has(c.id), 'Chat recipient has blacklisted you', ErrorCode.TargetBanYou)
            ensure(!legacyChatBans(c.state).has(peer), 'Chat recipient is blacklisted', ErrorCode.YouBanTarget)
            recipients = [peer]
            target = String(peer)
        } else if (type === 1) {
            const members = c.state.chatGroups?.[target]
            ensure(Array.isArray(members) && members.includes(c.id), 'Not a member of this chat group')
            recipients = [...new Set(members.map(peerId))]
            recipients.forEach(exists)
        } else if (type === 2) {
            target = String(
                peerId(target === '0' || target === '18446744073709551615' ? (c.state.chatWorldRoom ?? 1) : target),
            )
            c.state.chatWorldRoom = Number(target)
            broadcast = { kind: 'world', room: Number(target), sender: c.id }
        } else {
            target = String(c.state.world.map_id)
            broadcast = { kind: 'map', map: c.state.world.map_id, sender: c.id }
        }
        const emojiUse = r.type === 2 ? prepareChatEmojiUseDetails(c.tables, c.state, bytes) : null,
            emojiSync = emojiUse?.sync
        const info = store.appendChat(c.id, type, target, c.state.world.map_id, {
            msg: bytes.toString('base64'),
            time: c.now,
            type: r.type ?? 0,
            player_id: c.id,
            basic_info: publicProfile(c.state.player.basic_info),
            extra_info: extra.toString('base64'),
            bubbleId: selectedChatBubble(c.tables, c.state, r.bubbleId ?? 0),
            language: r.language ?? c.state.player.basic_info.language ?? 1,
        })
        if (emojiSync) {
            // appendChat and this account edit share Store.transact's SQLite
            // transaction, including encoding every notification and the ACK.
            c.state.chatEmoji = { ...c.state.chatEmoji, recent: [...emojiSync.lately_collects] }
            c.pushBefore('CSProtoChatEmojiSync', emojiSync)
        }
        recordAcceptedChatBehavior(c, type, info, Number(target), text)
        if (emojiUse && type === 0) recordAcceptedSpecialMeme(c, type, Number(target), info, emojiUse.id)
        const value = { target: { tid: target, chat_type: type }, chat: info }
        c.push('CSProtoChatInfoChange', value)
        for (const recipient of recipients)
            if (recipient !== c.id) {
                const { blocked, reads } = chatRoutingInfo(store, recipient)
                if (blocked === null || blocked.has(c.id)) continue
                c.pushTo(recipient, 'CSProtoChatInfoChange', {
                    ...value,
                    target: { tid: type === 0 ? String(c.id) : target, chat_type: type },
                })
                if (type === 0)
                    c.pushTo(recipient, 'CSProtoChatMsgCntSync', {
                        msg_list: [{ id: c.id, cnt: store.chatUnread(recipient, c.id, reads[c.id] ?? 0) }],
                    })
            }
        if (broadcast) c.broadcast(broadcast, 'CSProtoChatInfoChange', value)
        return { ban_time: 0 }
    })
    on('ChatInfoSync', (c, r) => history(c, r.id))
    on('DelFriendChat', (c, r) => deleteConversation(c, r, store))
    on('ChatSyncNew', (c, r) => {
        ensure((r.pids ?? []).length <= 50, 'Too many chat histories')
        return { chat_infos: [...new Set(r.pids ?? [])].map((id) => history(c, id)) }
    })
    on('ReadFriendChat', (c, r) => {
        const peer = peerId(r.id)
        exists(peer)
        const last = store.chatHistory(c.id, peer, 1).at(-1)?.order ?? 0
        ensure(peer !== c.id && last > 0, 'Chat conversation does not exist for this player', ErrorCode.ChatNotFound)
        // Current chatAction.req_readChatInfo sends only id. Mark the saved
        // conversation as read through this transaction's latest message;
        // explicitly supplied legacy cursors keep their bounded semantics.
        const order = Object.hasOwn(r, 'order') ? r.order : last
        ensure(Number.isInteger(order) && order >= 0 && order <= last, 'Invalid chat read marker')
        const previous = c.state.chatReads?.[peer] ?? 0
        ensure(
            Number.isInteger(previous) && previous >= 0 && previous <= 0xffffffff,
            'Invalid stored chat read marker',
            ErrorCode.GameConfig,
        )
        c.state.chatReads ??= {}
        c.state.chatReads[peer] = Math.max(previous, order)
        c.push('CSProtoChatMsgCntSync', {
            msg_list: [{ id: peer, cnt: store.chatUnread(c.id, peer, c.state.chatReads[peer]) }],
        })
        return {}
    })
    on('CreateFriendChat', (c, r) => {
        const peer = peerId(r.id)
        exists(peer)
        c.state.chatReads ??= {}
        c.state.chatReads[peer] ??= 0
        reopenConversation(c.state, peer)
        c.push('CSProtoChatListSync', { info: [history(c, peer)] })
        return { upgrade: 0 }
    })
}
