import React, { useState } from 'react';
import { ChatBubbleLeftRightIcon, PhoneIcon, VideoCameraIcon } from '@heroicons/react/24/outline';
import AvatarZoom from './AvatarZoom';

const ContactList = ({
    chats, activeChat, onSelectChat, loading, nicknames = {}, mutedChats = [],
    pinnedChats = [], storyUserIds = [], currentUserId, callsMode = false,
    onVoiceCall, onVideoCall, onDeleteSelected, searchActive = false
}) => {
    const [selectionMode, setSelectionMode] = useState(false);
    const [selectedIds, setSelectedIds] = useState([]);
    if (loading) {
        return (
            <div role="status" className="flex flex-1 items-center justify-center text-sm text-slate-400">
                Loading chats…
            </div>
        );
    }

    const getLastMsgPreview = (chat) => {
        const c = chat.lastMessage?.content || '';
        const t = chat.lastMessage?.type;
        if (!c) return 'No messages yet';
        if (t === 'image') return '📷 Photo';
        if (t === 'video') return '🎥 Video';
        if (t === 'audio') return '🎵 Voice message';
        if (t === 'file') return '📎 File';
        if (t === 'location' || t === 'live_location') return '📍 Location';
        if (t === 'gif') return '🎞️ GIF';
        if (t === 'sticker') return '🎭 Sticker';
        if (t === 'poll') return '📊 Poll';
        if (t === 'gift') return '🎁 Gift';
        if (t === 'deleted') return '🚫 This message was deleted';
        return c.length > 40 ? c.slice(0, 40) + '…' : c;
    };

    return (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {!callsMode && chats.length > 0 && <div className="chat-list-toolbar">
                <span>{selectionMode ? `${selectedIds.length} selected` : 'Conversations'}</span>
                <button type="button" onClick={() => { setSelectionMode(value => !value); setSelectedIds([]); }} className="chat-list-select">{selectionMode ? 'Cancel selection' : 'Select chats'}</button>
                {selectionMode && <button type="button" disabled={!selectedIds.length} onClick={() => { onDeleteSelected?.(selectedIds); setSelectionMode(false); setSelectedIds([]); }} className="rounded-lg bg-red-500/15 px-3 py-1.5 text-xs font-bold text-red-200 disabled:opacity-40">Delete {selectedIds.length || ''}</button>}
            </div>}
            {chats.length === 0 && (
                <div className="chat-list-empty">
                    <ChatBubbleLeftRightIcon aria-hidden="true" className="h-6 w-6" />
                    <p>{searchActive ? 'No matching chats' : 'No conversations yet'}</p>
                    {searchActive && <span>Try searching for a different name.</span>}
                </div>
            )}
            {chats.map(chat => {
                const isLockedPlaceholder = Boolean(chat.isLockedPlaceholder);
                const displayName = isLockedPlaceholder ? 'Locked chat' : nicknames[chat.id] || chat.name;
                const isMuted = !isLockedPlaceholder && mutedChats.includes(chat.id);
                const isPinned = !isLockedPlaceholder && pinnedChats.includes(chat.id);
                const isOnline = chat.participants?.some(p => p.username === chat.name && p.isOnline);
                const otherUser = !chat.isGroup
                    ? chat.participants?.find(p => p.id !== currentUserId)
                    : null;
                const hasStory = Boolean(otherUser && storyUserIds.includes(otherUser.id));
                const unreadCount = Number(chat.unreadCount || 0);

                return (
                    <div
                        key={chat.id}
                        onClick={() => {
                            if (selectionMode) setSelectedIds(current => current.includes(chat.id) ? current.filter(id => id !== chat.id) : [...current, chat.id]);
                            else if (!callsMode) onSelectChat(chat);
                        }}
                        className={`chat-list-row ${activeChat?.id === chat.id ? 'chat-list-row-active' : ''} ${callsMode ? 'chat-list-calls-row' : ''}`}
                    >
                        {selectionMode && <input type="checkbox" aria-label={`Select ${displayName}`} checked={selectedIds.includes(chat.id)} onChange={() => setSelectedIds(current => current.includes(chat.id) ? current.filter(id => id !== chat.id) : [...current, chat.id])} onClick={event => event.stopPropagation()} className="mr-3 h-4 w-4 accent-[#00a884]" />}
                        <div className="relative flex-shrink-0">
                            <div className={`rounded-full ${hasStory ? 'p-[2px] bg-gradient-to-tr from-[#00a884] via-emerald-300 to-[#00a884]' : ''}`}>
                                <div className={hasStory ? 'rounded-full border-2 border-[#111b21]' : ''}>
                                    <AvatarZoom src={chat.avatar || null} name={chat.name} size="w-12 h-12" />
                                </div>
                            </div>
                            <div className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-[#111b21] ${isOnline ? 'bg-green-500' : 'bg-gray-600'}`} />
                            {unreadCount > 0 && !callsMode && (
                                <span className="chat-list-unread">
                                    {unreadCount > 99 ? '99+' : unreadCount}
                                </span>
                            )}
                        </div>

                        <div className="ml-3 flex-1 min-w-0">
                            <div className="flex justify-between items-center gap-1">
                                <div className="flex items-center gap-1 min-w-0">
                                    {isPinned && <span className="text-[10px] text-[#00a884] flex-shrink-0">📌</span>}
                                    {!callsMode && !selectionMode ? (
                                        <button type="button" onClick={(event) => { event.stopPropagation(); onSelectChat(chat); }} aria-current={activeChat?.id === chat.id ? 'true' : undefined} className="chat-list-name">{displayName}</button>
                                    ) : <h3 className="chat-list-name">{displayName}</h3>}
                                    {isMuted && <span className="text-[10px] text-gray-500 flex-shrink-0">🔇</span>}
                                </div>
                                {!isLockedPlaceholder && chat.lastMessage?.timestamp && (
                                    <span className="text-[11px] text-gray-500 flex-shrink-0">
                                        {new Date(chat.lastMessage.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                    </span>
                                )}
                            </div>
                            {isLockedPlaceholder ? (
                                <p className="mt-0.5 truncate text-xs text-emerald-300">🔒 Enter PIN to view this conversation</p>
                            ) : callsMode ? (
                                <p className="mt-0.5 truncate text-xs text-slate-400">Voice and video calls</p>
                            ) : (
                                <p className={`text-xs truncate mt-0.5 ${unreadCount ? 'font-semibold text-gray-100' : 'text-gray-400'}`}>
                                    {getLastMsgPreview(chat)}
                                </p>
                            )}
                        </div>
                        {callsMode && !isLockedPlaceholder && (
                            <div className="ml-2 flex items-center gap-1">
                                <button type="button" onClick={() => onVoiceCall?.(chat)} className="chat-list-call" aria-label={`Voice call ${displayName}`}><PhoneIcon className="h-4 w-4" /></button>
                                <button type="button" onClick={() => onVideoCall?.(chat)} className="chat-list-call" aria-label={`Video call ${displayName}`}><VideoCameraIcon className="h-4 w-4" /></button>
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
};

export default ContactList;
