import React from 'react';
import AvatarZoom from '../../../components/AvatarZoom';
import ContactList from '../../../components/ContactList';
import StatusSection from '../../../components/StatusSection';
import { ArchiveBoxIcon, MagnifyingGlassIcon, PlusIcon, SparklesIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { MobileBottomNavigation } from './HomeNavigationRail';

export const ChatSidebar = ({
    activeChat,
    setActiveChat,
    user,
    token,
    openNewChat,
    onOpenAiChat,
    avatarInputRef,
    handleAvatarChange,
    handleDeleteAvatar,
    sidebarSearchQuery,
    setSidebarSearchQuery,
    handleStatusGroupsChange,
    storyUserIds,
    isMobile,
    mobileHomeTab,
    setMobileHomeTab,
    archivedChatsList,
    filteredChats,
    loadingChats,
    showArchive,
    setShowArchive,
    nicknames,
    mutedChats,
    pinnedChats,
    totalUnreadMessages,
    startCallForChat,
    onOpenShopping,
    onDeleteSelectedChats,
}) => {
    return (
        <div className={`reddit-chat-sidebar h-full min-h-0 w-full overflow-hidden md:w-[360px] lg:w-[390px] border-r border-gray-800 flex flex-col ${activeChat ? 'hidden md:flex' : 'flex'}`}>
            {/* Header */}
            <div className="chat-sidebar-header">
                <div className="flex min-w-0 items-center gap-3">
                    <div className="relative group cursor-pointer" title="Change profile photo">
                        <AvatarZoom src={user?.avatar} name={user?.username} size="w-10 h-10" />
                        <div className="absolute inset-0 hidden group-hover:flex flex-col items-center justify-center rounded-full bg-black/70 z-10 pointer-events-none gap-0.5">
                            <span onClick={(e) => { e.stopPropagation(); avatarInputRef.current?.click(); }} className="text-[9px] text-white leading-tight pointer-events-auto cursor-pointer hover:text-[#00a884] transition-colors p-1">Edit</span>
                            {user?.avatar && !user.avatar.includes('dicebear') && (
                                <span onClick={(e) => { e.stopPropagation(); handleDeleteAvatar(e); }} className="text-[9px] text-red-400 leading-tight pointer-events-auto cursor-pointer hover:text-red-300 transition-colors px-1">Delete</span>
                            )}
                        </div>
                    </div>
                    <input
                        ref={avatarInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleAvatarChange}
                        className="hidden"
                    />
                    <div className="min-w-0">
                        <h2 className="truncate text-sm font-semibold text-white">{user?.username}</h2>
                        <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-400"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-400" />Online</p>
                    </div>
                </div>
                <div className="flex shrink-0 gap-2">
                    <button
                        type="button"
                        onClick={onOpenAiChat}
                        className="chat-sidebar-icon chat-sidebar-icon-secondary"
                        title="Talk to AI"
                        aria-label="Talk to AI"
                    >
                        <SparklesIcon className="h-5 w-5" />
                    </button>
                    <button type="button" onClick={openNewChat} className="chat-sidebar-icon chat-sidebar-icon-primary" aria-label="New chat" title="New chat">
                        <PlusIcon className="h-5 w-5" />
                    </button>
                </div>
            </div>

            <div className="chat-sidebar-search-area">
                <div className="chat-sidebar-search">
                    <MagnifyingGlassIcon aria-hidden="true" className="h-5 w-5 shrink-0" />
                    <input
                        type="text"
                        aria-label="Search chats"
                        value={sidebarSearchQuery}
                        onChange={(event) => setSidebarSearchQuery(event.target.value)}
                        placeholder="Search chats"
                    />
                    {sidebarSearchQuery && (
                        <button type="button" onClick={() => setSidebarSearchQuery('')} aria-label="Clear chat search">
                            <XMarkIcon aria-hidden="true" className="h-4 w-4" />
                        </button>
                    )}
                </div>
            </div>

            {/* Stories stay above chats on desktop */}
            <div className="hidden md:block">
                <StatusSection user={user} token={token} onStatusGroupsChange={handleStatusGroupsChange} />
            </div>

            {/* Archive toggle button */}
            {(!isMobile || mobileHomeTab === 'chats') && archivedChatsList.length > 0 && (
                <button
                    onClick={() => setShowArchive(v => !v)}
                    type="button"
                    aria-expanded={showArchive}
                    className="chat-sidebar-archive"
                >
                    <ArchiveBoxIcon aria-hidden="true" className="h-4 w-4" />
                    <span className="font-semibold">{showArchive ? 'Hide Archived' : `Archived (${archivedChatsList.length})`}</span>
                </button>
            )}

            {/* Contact list by view mode */}
            {isMobile && mobileHomeTab === 'stories' ? (
                <StatusSection
                    user={user}
                    token={token}
                    onStatusGroupsChange={handleStatusGroupsChange}
                    mobileFull
                />
            ) : isMobile && mobileHomeTab === 'calls' ? (
                <ContactList
                    searchActive={Boolean(sidebarSearchQuery.trim())}
                    chats={filteredChats}
                    activeChat={activeChat}
                    onSelectChat={setActiveChat}
                    loading={loadingChats}
                    currentUserId={user?.id}
                    storyUserIds={storyUserIds}
                    callsMode
                    onVoiceCall={(chat) => startCallForChat(chat, 'voice')}
                    onVideoCall={(chat) => startCallForChat(chat, 'video')}
                    onDeleteSelected={onDeleteSelectedChats}
                />
            ) : showArchive ? (
                <ContactList
                    chats={archivedChatsList}
                    activeChat={activeChat}
                    onSelectChat={(chat) => { setActiveChat(chat); setShowArchive(false); }}
                    loading={false}
                    nicknames={nicknames}
                    mutedChats={mutedChats}
                    pinnedChats={pinnedChats}
                    currentUserId={user?.id}
                    storyUserIds={storyUserIds}
                    onDeleteSelected={onDeleteSelectedChats}
                />
            ) : (
                <ContactList
                    searchActive={Boolean(sidebarSearchQuery.trim())}
                    chats={isMobile && mobileHomeTab === 'groups' ? filteredChats.filter(chat => chat.isGroup) : filteredChats}
                    activeChat={activeChat}
                    onSelectChat={setActiveChat}
                    loading={loadingChats}
                    nicknames={nicknames}
                    mutedChats={mutedChats}
                    pinnedChats={pinnedChats}
                    currentUserId={user?.id}
                    storyUserIds={storyUserIds}
                    onDeleteSelected={onDeleteSelectedChats}
                />
            )}

            {/* Phone bottom navigation */}
            <MobileBottomNavigation
                mobileHomeTab={mobileHomeTab}
                setMobileHomeTab={setMobileHomeTab}
                totalUnreadMessages={totalUnreadMessages}
                setShowArchive={setShowArchive}
                onOpenShopping={onOpenShopping}
            />
        </div>
    );
};
