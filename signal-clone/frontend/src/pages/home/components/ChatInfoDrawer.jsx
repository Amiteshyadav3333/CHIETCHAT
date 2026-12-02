import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import './chatInfoDrawer.css';
import TelegramGroupInfo from '../../../components/TelegramGroupInfo';
import AvatarZoom from '../../../components/AvatarZoom';
import ContactSettingRow from '../../../components/ContactSettingRow';
import ChatPreferences from '../../../components/ChatPreferences';
import { XMarkIcon, TrashIcon, NoSymbolIcon, PhoneIcon, VideoCameraIcon, FlagIcon, Cog6ToothIcon } from '@heroicons/react/24/outline';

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
    formatLastSeen,
    startCall,
}) => {
    const [savingLastSeen, setSavingLastSeen] = useState(false);
    const [lastSeenError, setLastSeenError] = useState('');
    const closeButton = useRef(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [expandedSection, setExpandedSection] = useState(null);
    const toggleSection = key => setExpandedSection(current => current === key ? null : key);
    const [report, setReport] = useState(null);
    const [reportPending, setReportPending] = useState(false);
    const contactOpen = Boolean(showInfoPanel && visibleActiveChat && !visibleActiveChat.isGroup);

    const contactChatId = contactOpen ? visibleActiveChat.id : null;
    useEffect(() => {
        setSettingsOpen(false);
        setExpandedSection(null);
    }, [contactChatId]);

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
    const isBlocked = other && blockedUsers.some(id => String(id) === String(other.id));
    const activeReport = report?.contactId === other?.id ? report : null;
    const close = () => { setSettingsOpen(false); setExpandedSection(null); setReport(null); setShowInfoPanel(false); };

    async function submitReport(event) {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get('reason') || '').trim();
        if (!reason || reportPending || !other) return;
        setReportPending(true);
        try {
            await axios.post('/api/user/report', { userId: other.id, reason }, {
                headers: { Authorization: `Bearer ${token}` },
            });
            setReport({ contactId: other.id, feedback: 'Report submitted.' });
        } catch (error) {
            setReport({ contactId: other.id, open: true, feedback: error.response?.data?.error || 'Could not submit report.' });
        } finally {
            setReportPending(false);
        }
    }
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
        <div className="contact-drawer-overlay absolute inset-0 z-40 flex justify-end" onClick={close}>
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="contact-info-title"
                className="contact-drawer animate-slide-left"
                onClick={event => event.stopPropagation()}
                onKeyDown={event => {
                    if (event.key === 'Escape' && !event.defaultPrevented) {
                        event.preventDefault();
                        event.stopPropagation();
                        close();
                    } else if (event.key === 'Tab') {
                        const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled), a[href], textarea:not(:disabled), select:not(:disabled), input:not(:disabled)')]
                            .filter(control => control.getClientRects().length && control.tabIndex >= 0);
                        const destination = event.shiftKey ? controls.at(-1) : controls[0];
                        const boundary = event.shiftKey ? controls[0] : controls.at(-1);
                        if (destination && document.activeElement === boundary) {
                            event.preventDefault();
                            destination.focus();
                        }
                    }
                }}
            >
                <header className="contact-drawer-header">
                    <h2 id="contact-info-title">Contact Info</h2>
                    <button ref={closeButton} type="button" onClick={close} aria-label="Close Contact Info">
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
                        <ContactSettingRow
                            title="Main Settings"
                            icon={Cog6ToothIcon}
                            open={settingsOpen}
                            onClick={() => {
                                setSettingsOpen(!settingsOpen);
                                setExpandedSection(null);
                            }}
                        >
                            {other && !isBlocked && startCall && (
                                <div className="contact-drawer-quick-actions">
                                    <button type="button" onClick={() => { close(); startCall('voice'); }}>
                                        <PhoneIcon aria-hidden="true" /> Voice Call
                                    </button>
                                    <button type="button" onClick={() => { close(); startCall('video'); }}>
                                        <VideoCameraIcon aria-hidden="true" /> Video Call
                                    </button>
                                </div>
                            )}
                            {other && (
                                <ContactSettingRow title="Last seen" open={expandedSection === 'last-seen'} onClick={() => toggleSection('last-seen')}>
                                    <div className="flex items-center justify-between gap-3">
                                        <span className="text-sm text-white">{user?.hideLastSeen ? 'Share with this contact' : 'Managed in Privacy settings'}</span>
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
                                </ContactSettingRow>
                            )}
                            {other && (
                                <ContactSettingRow title="Contact profile photo" open={expandedSection === 'photo'} onClick={() => toggleSection('photo')}>
                                    <div className="flex items-center gap-3">
                                        <AvatarZoom
                                            src={visibleActiveChat.myAvatarForContact || user?.avatar}
                                            name="Your DP for this contact"
                                            size="w-12 h-12"
                                            className="border border-slate-600"
                                        />
                                    </div>
                                    <div className="mt-3 flex gap-2">
                                        <button onClick={() => contactDpInputRef.current?.click()} className="contact-drawer-profile-action">
                                            {visibleActiveChat.hasCustomAvatarForContact ? 'Change photo' : 'Set photo'}
                                        </button>
                                        {visibleActiveChat.hasCustomAvatarForContact && (
                                            <button onClick={() => resetContactDp(other.id)} className="contact-drawer-reset-action">
                                                Use default
                                            </button>
                                        )}
                                    </div>
                                    <input ref={contactDpInputRef} type="file" accept="image/*" className="hidden" onChange={event => handleContactDpChange(event, other.id)} />
                                </ContactSettingRow>
                            )}
                            {contactBusinessInfo?.business?.businessName && (
                                <ContactSettingRow title="Business info" open={expandedSection === 'business'} onClick={() => toggleSection('business')}>
                                    <p className="font-semibold text-white">{contactBusinessInfo.business.businessName}</p>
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
                                </ContactSettingRow>
                            )}
                            <ChatPreferences
                                expandedSection={expandedSection}
                                toggleSection={toggleSection}
                                wallpaper={wallpaper}
                                onWallpaperChange={setWallpaper}
                                customWallpaper={customWallpaper}
                                onCustomWallpaperChange={onCustomWallpaperChange}
                                onResetWallpaper={onResetWallpaper}
                                disappearingTtl={disappearingTtl}
                                onDisappearingChange={updateDisappearingTtl}
                                chatId={visibleActiveChat.id}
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
                            {other && <ContactSettingRow title={isBlocked ? 'Unblock user' : 'Block user'} icon={NoSymbolIcon}
                                onClick={() => isBlocked ? handleUnblockUser(other.id) : handleBlockUser(other.id)} />}
                            {other && <ContactSettingRow title="Report User" icon={FlagIcon} open={expandedSection === 'report'}
                                onClick={() => toggleSection('report')}>
                                {(!activeReport?.feedback || activeReport.open) && <form className="contact-drawer-report" onSubmit={submitReport}>
                                    <label>Reason<textarea name="reason" maxLength={250} required /></label>
                                    <button type="submit" disabled={reportPending}>{reportPending ? 'Submitting…' : 'Submit report'}</button>
                                </form>}
                                {activeReport?.feedback && <p role="status" className="text-sm text-gray-200">{activeReport.feedback}</p>}
                            </ContactSettingRow>}
                            <ContactSettingRow title="Delete Chat" icon={TrashIcon}
                                onClick={() => { close(); handleDeleteChat(visibleActiveChat.id); }} />
                        </ContactSettingRow>
                    </div>
                </div>
            </div>
        </div>
    );
};
