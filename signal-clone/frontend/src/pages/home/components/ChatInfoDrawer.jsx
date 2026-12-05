import CallLinkCreator from '../../../features/calls/CallLinkCreator';
import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import TelegramGroupInfo from '../../../components/TelegramGroupInfo';
import AvatarZoom from '../../../components/AvatarZoom';
import ChatPreferences from '../../../components/ChatPreferences';
import { XMarkIcon, TrashIcon, NoSymbolIcon, PhoneIcon, ChevronDownIcon } from '@heroicons/react/24/outline';

export const ChatInfoDrawer = ({
    showInfoPanel,
    setShowInfoPanel,
    visibleActiveChat,
    user,
    token,
    messages,
    groupRequests,
    handleRespondRequest,
    handleToggleMuteGroup,
    handleDeleteChat,
    setChats,
    setActiveChat,
    wallpaper,
    setWallpaper,
    customWallpaper,
    onCustomWallpaperChange,
    onResetWallpaper,
    onUserUpdated,
    disappearingTtl,
    updateDisappearingTtl,
    setShowChatDraw,
    snapMode,
    updateSnapMode,
    liveNoteEnabled,
    updateLiveNote,
    ringChatBell,
    chatLocked,
    onToggleChatLock,
    getOtherParticipant,
    blockedUsers,
    handleBlockUser,
    handleUnblockUser,
    contactBusinessInfo,
    contactDpInputRef,
    handleContactDpChange,
    resetContactDp,
    sendCallLink,
    formatLastSeen,
}) => {
    const [savingLastSeen, setSavingLastSeen] = useState(false);
    const [lastSeenError, setLastSeenError] = useState('');
    const closeButton = useRef(null);
    const contactOpen = Boolean(showInfoPanel && visibleActiveChat && !visibleActiveChat.isGroup);

    useEffect(() => {
        if (!contactOpen) return;
        const previousFocus = document.activeElement;
        closeButton.current?.focus();
        return () => {
            if (previousFocus?.isConnected) previousFocus.focus();
        };
    }, [contactOpen]);


    if (!showInfoPanel || !visibleActiveChat) return null;

    if (visibleActiveChat.isGroup) {
        return (
            <TelegramGroupInfo
                chat={visibleActiveChat}
                user={user}
                token={token}
                messages={messages}
                requests={groupRequests}
                onRespondRequest={handleRespondRequest}
                onClose={() => setShowInfoPanel(false)}
                onTogglePosting={handleToggleMuteGroup}
                onDelete={() => { setShowInfoPanel(false); handleDeleteChat(visibleActiveChat.id); }}
                onUpdated={(settings) => {
                    setChats(prev => prev.map(item => item.id === visibleActiveChat.id ? { ...item, ...settings } : item));
                    setActiveChat(prev => prev?.id === visibleActiveChat.id ? { ...prev, ...settings } : prev);
                }}
            />
        );
    }

    const other = getOtherParticipant(visibleActiveChat);
    const isBlocked = other && blockedUsers.includes(other.id);
    const exceptionTokens = String(user?.lastSeenExceptions || '').split(',').map(token => token.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
    const contactTokens = [other?.id, other?.username, other?.platformId]
        .filter(value => value !== null && value !== undefined && String(value).trim())
        .map(value => String(value).trim().toLowerCase().replace(/^@/, ''));
    const sharesLastSeenWithContact = contactTokens.some(value => exceptionTokens.includes(value));
    const toggleLastSeenForContact = async () => {
        if (!other || !user?.hideLastSeen || savingLastSeen) return;
        const next = sharesLastSeenWithContact
            ? exceptionTokens.filter(value => !contactTokens.includes(value))
            : [...new Set([...exceptionTokens, String(other.platformId || other.username || other.id).trim().toLowerCase().replace(/^@/, '')])];
        setSavingLastSeen(true);
        setLastSeenError('');
        try {
            const response = await axios.put('/api/user/privacy', { lastSeenExceptions: next.join(',') }, {
                headers: { Authorization: `Bearer ${token}` },
            });
            onUserUpdated?.(response.data);
        } catch (error) {
            setLastSeenError(error.response?.data?.error || 'Could not update last-seen visibility.');
        } finally {
            setSavingLastSeen(false);
        }
    };

    return (
        <div className="contact-drawer-overlay absolute inset-0 z-40 flex justify-end" onClick={() => setShowInfoPanel(false)}>
            <div
                role="dialog"
                aria-labelledby="contact-info-title"
                className="contact-drawer animate-slide-left"
                onClick={event => event.stopPropagation()}
                onKeyDown={event => {
                    if (event.key === 'Escape' && !event.defaultPrevented) {
                        event.stopPropagation();
                        setShowInfoPanel(false);
                    }
                }}
            >
                <header className="contact-drawer-header">
                    <h2 id="contact-info-title">Contact Info</h2>
                    <button ref={closeButton} type="button" onClick={() => setShowInfoPanel(false)} aria-label="Close Contact Info">
                        <XMarkIcon aria-hidden="true" className="h-5 w-5" />
                    </button>
                </header>
                <div className="contact-drawer-body">
                    <div className="contact-drawer-profile">
                        <AvatarZoom
                            src={visibleActiveChat.avatar || other?.avatar}
                            name={visibleActiveChat.name || other?.username}
                            size="w-24 h-24"
                            className="contact-drawer-avatar"
                        />
                        <h3 className="contact-drawer-name">{other?.username || visibleActiveChat.name}</h3>
                        {other && <p className="contact-drawer-handle">@{other.platformId || `user_${other.id}`}</p>}
                        {other?.phone && <p className="contact-drawer-phone"><PhoneIcon aria-hidden="true" className="h-4 w-4" />{other.phone}</p>}
                        <p className={`contact-drawer-presence ${other?.isOnline ? 'contact-drawer-online' : ''}`}>
                            {other?.isOnline ? 'Online' : formatLastSeen(other?.lastSeen)}
                        </p>
                    </div>
                    <div className="contact-drawer-sections">
                        {contactBusinessInfo?.business?.businessName && (
                            <div className="contact-drawer-card">
                                <div className="flex items-center justify-between gap-2">
                                    <p className="font-semibold text-white">{contactBusinessInfo.business.businessName}</p>
                                    <span className="rounded-full bg-emerald-500/15 px-2 py-1 text-[9px] font-bold uppercase text-emerald-300">Business</span>
                                </div>
                                <p className="mt-1 text-xs text-emerald-300">{contactBusinessInfo.business.category}</p>
                                <p className="mt-2 text-xs leading-5 text-gray-400">{contactBusinessInfo.business.description}</p>
                                {contactBusinessInfo.business.openingHours && <p className="mt-2 text-[11px] text-gray-400">🕘 {contactBusinessInfo.business.openingHours}</p>}
                                {contactBusinessInfo.business.address && <p className="mt-1 text-[11px] text-gray-400">📍 {contactBusinessInfo.business.address}</p>}
                                {!!contactBusinessInfo.products?.length && <p className="mt-3 text-[10px] font-bold uppercase tracking-wider text-emerald-400">Catalog ({contactBusinessInfo.products.length})</p>}
                                <div className="mt-2 space-y-2">
                                    {contactBusinessInfo.products?.map(product => (
                                        <div key={product.id} className="flex items-center gap-2 rounded-lg bg-black/20 p-2">
                                            {product.imageUrl && <img src={product.imageUrl} alt="" className="h-10 w-10 rounded object-cover" />}
                                            <div className="min-w-0 flex-1">
                                                <p className="truncate text-xs font-semibold text-white">{product.name}</p>
                                                <p className="text-[11px] text-emerald-300">₹{Number(product.price).toFixed(2)} · {product.inStock ? 'In stock' : 'Out of stock'}</p>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                        <details key={visibleActiveChat.id} className="contact-drawer-card group">
                            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between rounded-lg px-2 text-sm font-semibold text-white hover:bg-white/5 [&::-webkit-details-marker]:hidden">
                                Enhance
                                <ChevronDownIcon aria-hidden="true" className="h-4 w-4 text-emerald-300 transition-transform group-open:rotate-180" />
                            </summary>
                            <div className="mt-2 grid gap-2">
                                {other && (
                                    <section className="contact-drawer-card" aria-label="Last seen sharing">
                                        <div className="flex items-center justify-between gap-3">
                                            <p className="text-sm font-semibold text-white">Last seen visibility</p>
                                            <button
                                                type="button"
                                                role="switch"
                                                aria-label={`Show last seen to ${other.username || 'this contact'}`}
                                                aria-checked={!user?.hideLastSeen || sharesLastSeenWithContact}
                                                disabled={!user?.hideLastSeen || savingLastSeen}
                                                onClick={toggleLastSeenForContact}
                                                className={`h-7 w-12 shrink-0 rounded-full p-1 transition disabled:cursor-not-allowed disabled:opacity-50 ${!user?.hideLastSeen || sharesLastSeenWithContact ? 'bg-sky-500' : 'bg-gray-700'}`}
                                            >
                                                <span className={`block h-5 w-5 rounded-full bg-white transition ${!user?.hideLastSeen || sharesLastSeenWithContact ? 'translate-x-5' : ''}`} />
                                            </button>
                                        </div>
                                        {savingLastSeen && <p className="mt-2 text-[11px] text-sky-200">Saving…</p>}
                                        {lastSeenError && <p role="alert" className="mt-2 text-[11px] text-red-300">{lastSeenError}</p>}
                                    </section>
                                )}
                                {other && (
                                    <div className="contact-drawer-card">
                                        <div className="flex items-center gap-3">
                                            <AvatarZoom
                                                src={visibleActiveChat.myAvatarForContact || user?.avatar}
                                                name="Your DP for this contact"
                                                size="w-12 h-12"
                                                className="border border-slate-600"
                                            />
                                            <div className="min-w-0 flex-1">
                                                <p className="text-sm font-semibold text-white">Your DP for {other.username}</p>
                                            </div>
                                        </div>
                                        <div className="mt-3 flex gap-2">
                                            <button onClick={() => contactDpInputRef.current?.click()} className="contact-drawer-profile-action">
                                                {visibleActiveChat.hasCustomAvatarForContact ? 'Change special DP' : 'Set special DP'}
                                            </button>
                                            {visibleActiveChat.hasCustomAvatarForContact && (
                                                <button onClick={() => resetContactDp(other.id)} className="contact-drawer-reset-action">
                                                    Use default
                                                </button>
                                            )}
                                        </div>
                                        <input ref={contactDpInputRef} type="file" accept="image/*" className="hidden" onChange={event => handleContactDpChange(event, other.id)} />
                                    </div>
                                )}
                                <details className="rounded-xl border border-white/10 bg-white/5 p-3 text-white">
                            <summary className="cursor-pointer px-1 py-1 text-sm font-semibold">Call Links</summary>
                            <div className="mt-3"><CallLinkCreator token={token} onSend={sendCallLink} /></div>
                        </details>
                        <ChatPreferences
                                    wallpaper={wallpaper}
                                    onWallpaperChange={setWallpaper}
                                    customWallpaper={customWallpaper}
                                    onCustomWallpaperChange={onCustomWallpaperChange}
                                    onResetWallpaper={onResetWallpaper}
                                    disappearingTtl={disappearingTtl}
                                    onDisappearingChange={updateDisappearingTtl}
                                    chatId={visibleActiveChat.id}
                                    contactId={other?.id}
                                    onOpenDraw={() => { setShowInfoPanel(false); setShowChatDraw(true); }}
                                    snapMode={snapMode}
                                    onSnapModeChange={updateSnapMode}
                                    liveNoteEnabled={liveNoteEnabled}
                                    onLiveNoteChange={updateLiveNote}
                                    onRingBell={ringChatBell}
                                    canRingBell={!visibleActiveChat.isGroup}
                                    chatLocked={chatLocked}
                                    onToggleChatLock={!visibleActiveChat.isGroup ? onToggleChatLock : null}
                                    user={user}
                                    token={token}
                                    onUserUpdated={onUserUpdated}
                                />
                            </div>
                        </details>
                        <div className="contact-drawer-actions">
                            {other && (
                                <button
                                    type="button"
                                    onClick={() => isBlocked ? handleUnblockUser(other.id) : handleBlockUser(other.id)}
                                    className={`flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium transition-colors ${isBlocked ? 'text-green-400 hover:bg-green-500/10' : 'text-red-400 hover:bg-red-500/10'}`}
                                >
                                    <NoSymbolIcon className="w-5 h-5" />
                                    {isBlocked ? `Unblock ${other.username}` : `Block ${other.username}`}
                                </button>
                            )}
                            {other && (
                                <button
                                    onClick={() => alert(`Report submitted for ${other.username}. Our moderation team will review this chat.`)}
                                    className="flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium text-yellow-400 hover:bg-yellow-500/10 transition-colors"
                                >
                                    <NoSymbolIcon className="w-5 h-5" />
                                    Report User
                                </button>
                            )}
                            <button
                                onClick={() => { setShowInfoPanel(false); handleDeleteChat(visibleActiveChat.id); }}
                                className="flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium text-red-400 hover:bg-red-500/10 transition-colors"
                            >
                                <TrashIcon className="w-5 h-5" />
                                Delete Chat
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};
