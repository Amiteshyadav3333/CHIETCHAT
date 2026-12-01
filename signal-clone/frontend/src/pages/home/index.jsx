import React, { useState, useEffect, useContext, useRef, useCallback } from 'react';
import axios from 'axios';
import { AuthContext } from '../../context/AuthContext';
import { SocketContext } from '../../context/SocketContext';
import { useEncryption } from '../../hooks/useEncryption';
import {
    assertPinnedPublicKey, decryptEnvelope, decryptMediaDescriptor,
    encryptForRecipients, encryptMediaForRecipients, encryptLargeSnapVideo,
    isEncryptedMediaDescriptor, isEncryptedPayload
} from '../../utils/encryption';
import { MAX_SNAP_VIDEO_BYTES } from '../../utils/snapChunkCrypto';
import { sendSnapVideoDirect, receiveSnapVideoDirect } from '../../utils/p2pSnapTransfer';
import { setChatSnapMediaExpiry } from '../../utils/snapMediaStore';
import { compressImage, compressVideo, getFileCategory } from '../../utils/mediaCompressor';
import { enqueueOfflineMessage, processOfflineQueue } from '../../utils/offlineQueue';
import {
    clearEncryptedMessageCache, loadEncryptedMessages, purgeLegacyMessageCaches,
    removeEncryptedMessage, saveEncryptedMessages, updateEncryptedMessageContent,
    upsertEncryptedMessage
} from '../../utils/encryptedMessageCache';
import { loadChatMetadata, saveChatMetadata } from '../../utils/chatMetadataCache';
import { emitWithAcknowledgement } from '../../utils/socketAcknowledgement';
import { photoUrlToStickerFile } from '../../utils/photoSticker';
import { useScheduledMessageSender } from '../../features/chat';
import { applyLiveLocationUpdate, useLiveLocationSharing } from '../../features/location';
import { useRealtimeNotifications } from '../../features/notifications';
import { applyPollVoteUpdate } from '../../features/polls';
import { playMessageNotification } from '../../utils/customNotificationSounds';
import { ensureDevicePin, verifyDevicePin } from '../../utils/deviceLock';

import { directChatPath, useHomeNavigation } from './hooks/useHomeNavigation';
import { useNavigate, useParams, usePathname } from '../../utils/clientRouter';
import { useChatPreferences } from './hooks/useChatPreferences';
import { useCallManager } from './hooks/useCallManager';
import { useGroupDetails } from './hooks/useGroupDetails';

import { AppTopBar, HomeNavigationRail } from './components/HomeNavigationRail';
import { ChatSidebar } from './components/ChatSidebar';
import { ChatWindowView } from './components/ChatWindowView';
import { ChatInfoDrawer } from './components/ChatInfoDrawer';
import IncomingChatBell from './components/IncomingChatBell';
import { CallOverlayContainer } from './components/CallOverlayContainer';
import { FeatureOverlays } from './components/FeatureOverlays';
import { HomeModalsContainer } from './components/HomeModalsContainer';
import { ChatPrivacyLockOverlay } from '../../components/HomeOverlays';
import ShopMarketplace from '../../components/ShopMarketplace';
import ImageCropperModal from '../../components/cropper/ImageCropperModal';
import { useBackHandler } from '../../utils/backNavigation';
import AppFeatureTour from '../../components/AppFeatureTour';

import {
    ChatBubbleLeftRightIcon, PlayIcon, PhotoIcon, ShoppingBagIcon,
    MicrophoneIcon, BellIcon, PlusIcon,
    Cog6ToothIcon
} from '@heroicons/react/24/outline';

const readVideoDuration = (file) => new Promise(resolve => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
        const duration = Number.isFinite(video.duration) ? video.duration : 0;
        URL.revokeObjectURL(url);
        resolve(duration);
    };
    video.onerror = () => { URL.revokeObjectURL(url); resolve(0); };
    video.src = url;
});

const sameUserId = (first, second) => first !== null && first !== undefined
    && second !== null && second !== undefined && String(first) === String(second);

export const Home = () => {
    const { chatId: routeChatId } = useParams();
    const pathname = usePathname();
    const navigate = useNavigate();
    const previousPathname = useRef(pathname);
    const previousChatRouteId = useRef(null);
    const { user, token, logout, updateUser } = useContext(AuthContext);
    const localLockUserKey = user?.id || 'default';
    const [lockedChatIds, setLockedChatIds] = useState(() => {
        try { return JSON.parse(localStorage.getItem(`chat_locked_ids_${localLockUserKey}`) || '[]').map(String); } catch { return []; }
    });
    const [unlockedChatIds, setUnlockedChatIds] = useState([]);
    const [chatAreaLockEnabled, setChatAreaLockEnabled] = useState(() => localStorage.getItem(`chat_area_lock_enabled_${localLockUserKey}`) === '1');
    const [chatAreaUnlocked, setChatAreaUnlocked] = useState(false);
    const [privacyUnlockRequest, setPrivacyUnlockRequest] = useState(null);
    const [pendingProtectedChat, setPendingProtectedChat] = useState(null);
    const [privacyPin, setPrivacyPin] = useState('');
    const [privacyPinError, setPrivacyPinError] = useState('');
    const { socket } = useContext(SocketContext);
    const { publicKey, privateKey } = useEncryption(user, token);

    const [chats, setChats] = useState(() => loadChatMetadata(user?.id));
    const [activeChat, setActiveChat] = useState(null);
    const [showShoppingMarketplace, setShowShoppingMarketplace] = useState(false);
    const [chatWallpaperPrefs, setChatWallpaperPrefs] = useState(() => {
        try { return JSON.parse(localStorage.getItem('chat_wallpaper_preferences') || '{}'); } catch { return {}; }
    });
    const [isOnline, setIsOnline] = useState(navigator.onLine);
    const [messages, setMessages] = useState(() => {
        purgeLegacyMessageCaches();
        return [];
    });
    const [loadingChats, setLoadingChats] = useState(() => !loadChatMetadata(user?.id).length);
    const [chatsResolved, setChatsResolved] = useState(false);

    // Custom Hooks
    const nav = useHomeNavigation();
    const prefs = useChatPreferences(user);
    const openChatUnlocked = useCallback(chat => {
        if (!chat?.id) return false;
        setChats(current => current.some(item => String(item.id) === String(chat.id))
            ? current
            : [chat, ...current]);
        return nav.openChat(chat, setActiveChat);
    }, [nav.openChat]);
    const navigateToChat = useCallback((chat) => {
        if (!chat?.id) return false;
        const actualChat = chats.find(item => String(item.id) === String(chat.id)) || chat;
        if (chatAreaLockEnabled && !chatAreaUnlocked) {
            setPendingProtectedChat(actualChat);
            setPrivacyUnlockRequest({ type: 'area' });
            setPrivacyPin(''); setPrivacyPinError('');
            return false;
        }
        if (lockedChatIds.includes(String(chat.id)) && !unlockedChatIds.includes(String(chat.id))) {
            setPendingProtectedChat(actualChat);
            setPrivacyUnlockRequest({ type: 'chat' });
            setPrivacyPin(''); setPrivacyPinError('');
            return false;
        }
        return openChatUnlocked(actualChat);
    }, [chats, chatAreaLockEnabled, chatAreaUnlocked, lockedChatIds, unlockedChatIds, openChatUnlocked]);

    const handleToggleChatLock = useCallback(async chat => {
        if (!chat?.id) return;
        const chatId = String(chat.id);
        if (lockedChatIds.includes(chatId)) {
            const pin = window.prompt('Enter your privacy PIN to unlock this chat:');
            if (!pin) return;
            if (!await verifyDevicePin(pin)) return window.alert('Incorrect privacy PIN.');
            const next = lockedChatIds.filter(id => id !== chatId);
            localStorage.setItem(`chat_locked_ids_${localLockUserKey}`, JSON.stringify(next));
            setLockedChatIds(next);
            setUnlockedChatIds(ids => ids.filter(id => id !== chatId));
            window.dispatchEvent(new CustomEvent('chat-locks-changed', { detail: { userId: user?.id, ids: next } }));
            return;
        }
        if (!await ensureDevicePin()) return;
        const next = [...new Set([...lockedChatIds, chatId])];
        localStorage.setItem(`chat_locked_ids_${localLockUserKey}`, JSON.stringify(next));
        setLockedChatIds(next);
        setUnlockedChatIds(ids => ids.filter(id => id !== chatId));
        window.dispatchEvent(new CustomEvent('chat-locks-changed', { detail: { userId: user?.id, ids: next } }));
        if (String(activeChat?.id) === chatId) {
            setActiveChat(null);
            localStorage.removeItem('activeChatId');
            navigate('/chats', { replace: true });
        }
    }, [lockedChatIds, localLockUserKey, user?.id, activeChat?.id, navigate]);

    const saveChatWallpaperPref = useCallback((chatId, preference) => {
        setChatWallpaperPrefs(current => {
            const next = { ...current };
            if (preference) next[String(chatId)] = preference;
            else delete next[String(chatId)];
            try {
                localStorage.setItem('chat_wallpaper_preferences', JSON.stringify(next));
            } catch {
                window.alert('This device is out of space for more custom wallpapers. Remove a saved wallpaper and try again.');
                return current;
            }
            return next;
        });
    }, []);

    // Chat room specific states
    const [replyTo, setReplyTo] = useState(null);
    const [showInfoPanel, setShowInfoPanel] = useState(false);
    const [contactBusinessInfo, setContactBusinessInfo] = useState(null);
    const [appLocked, setAppLocked] = useState(() => localStorage.getItem('app_lock_enabled') === '1');
    const [unlockPin, setUnlockPin] = useState('');
    const [unlockError, setUnlockError] = useState('');
    const [blockedUsers, setBlockedUsers] = useState([]);
    const [sidebarSearchQuery, setSidebarSearchQuery] = useState('');
    const [storyUserIds, setStoryUserIds] = useState([]);
    const [showFeatureTour, setShowFeatureTour] = useState(() => localStorage.getItem('cheetchat_tour_completed') !== '1');

    useEffect(() => {
        const handleStartTour = () => setShowFeatureTour(true);
        window.addEventListener('cheetchat-start-tour', handleStartTour);
        return () => window.removeEventListener('cheetchat-start-tour', handleStartTour);
    }, []);

    // Search Modal States
    const [showSearchModal, setShowSearchModal] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [searchedUser, setSearchedUser] = useState(null);
    const [globalSearchReel, setGlobalSearchReel] = useState(null);
    const [searchError, setSearchError] = useState('');
    const [showLinkPhoneModal, setShowLinkPhoneModal] = useState(false);
    const [linkPhone, setLinkPhone] = useState('');
    const [linkPhoneError, setLinkPhoneError] = useState('');
    const [linkingPhone, setLinkingPhone] = useState(false);

    // Notifications
    const [notifications, setNotifications] = useState([]);
    const [showNotifications, setShowNotifications] = useState(false);
    const [settingsInitialScreen, setSettingsInitialScreen] = useState(() => new URLSearchParams(window.location.search).get('seller') === '1' ? 'seller-setup' : 'settings');
    const [unreadCount, setUnreadCount] = useState(0);

    // Messaging extras
    const [chatTranslationLang, setChatTranslationLang] = useState('');
    const [typingUsers, setTypingUsers] = useState({});
    const [editingMessage, setEditingMessage] = useState(null);
    const [editText, setEditText] = useState('');
    const [forwardMessage, setForwardMessage] = useState(null);
    const [aiEnabled, setAiEnabled] = useState(localStorage.getItem('ai_grammar_fix_enabled') !== 'false');
    const [smartRepliesEnabled, setSmartRepliesEnabled] = useState(localStorage.getItem('smart_replies_enabled') === 'true');
    const [msgToDelete, setMsgToDelete] = useState(null);
    const [chatToDelete, setChatToDelete] = useState(null);
    const [showBioBanner, setShowBioBanner] = useState(true);

    const [drawSource, setDrawSource] = useState(null);
    const [showChatDraw, setShowChatDraw] = useState(false);
    const [disappearingTtl, setDisappearingTtl] = useState(0);
    const [snapMode, setSnapMode] = useState(false);
    const [snapNotice, setSnapNotice] = useState(null);
    const [liveNoteEnabled, setLiveNoteEnabled] = useState(false);
    const [liveNotePreviews, setLiveNotePreviews] = useState({});
    const [incomingBells, setIncomingBells] = useState([]);
    const liveNoteTimerRef = useRef(null);
    const liveNoteSequenceRef = useRef(0);
    const liveNoteExpiryRef = useRef({});
    const liveNoteSessionRef = useRef({ chatId: null, enabled: false });
    const [cameraOpenRequest, setCameraOpenRequest] = useState(0);
    const [photoReactionSource, setPhotoReactionSource] = useState(null);
    const [showTopDropdown, setShowTopDropdown] = useState(false);
    const [showMessageSearch, setShowMessageSearch] = useState(false);
    const [messageSearchQuery, setMessageSearchQuery] = useState('');
    const [showTopReactions, setShowTopReactions] = useState(false);
    const [topInfoMessage, setTopInfoMessage] = useState(null);
    const [uploadProgress, setUploadProgress] = useState(null);
    const [showEncryptionInfo, setShowEncryptionInfo] = useState(false);
    const [pendingCropImg, setPendingCropImg] = useState(null);

    // ─── Step-by-Step Back Button Handling (1-1 step back only) ───
    useBackHandler(Boolean(pendingCropImg), () => setPendingCropImg(null), 'crop-img');
    useBackHandler(Boolean(showChatDraw), () => setShowChatDraw(false), 'draw-studio');
    useBackHandler(Boolean(showMessageSearch), () => setShowMessageSearch(false), 'msg-search');
    useBackHandler(Boolean(showTopDropdown), () => setShowTopDropdown(false), 'top-dropdown');
    useBackHandler(Boolean(showTopReactions), () => setShowTopReactions(false), 'top-reactions');
    useBackHandler(Boolean(showSearchModal), () => setShowSearchModal(false), 'search-modal');
    useBackHandler(Boolean(showInfoPanel), () => setShowInfoPanel(false), 'info-panel');
    useBackHandler(Boolean(showNotifications), () => setShowNotifications(false), 'notifications');
    useBackHandler(Boolean(nav.navPeekOpen), () => nav.setNavPeekOpen(false), 'nav-peek');
    useBackHandler(Boolean(showLinkPhoneModal), () => setShowLinkPhoneModal(false), 'link-phone');
    useBackHandler(Boolean(showEncryptionInfo), () => setShowEncryptionInfo(false), 'encryption-info');
    useBackHandler(Boolean(editingMessage), () => setEditingMessage(null), 'edit-msg');
    useBackHandler(Boolean(forwardMessage), () => setForwardMessage(null), 'fwd-msg');
    useBackHandler(Boolean(msgToDelete), () => setMsgToDelete(null), 'del-msg');
    useBackHandler(Boolean(chatToDelete), () => setChatToDelete(null), 'del-chat');
    useBackHandler(Boolean(prefs.showArchive), () => prefs.setShowArchive(false), 'show-archive');

    // Computed Chat State
    const visibleActiveChat = activeChat
        ? chats.find(chat => chat.id === activeChat.id) || activeChat
        : null;

    const filteredChats = chats
        .filter(chat => !prefs.archivedChats.includes(chat.id))
        .filter(chat => chat.name?.toLowerCase().includes(sidebarSearchQuery.toLowerCase()))
        .sort((a, b) => {
            const aPin = prefs.pinnedChats.includes(a.id) ? 1 : 0;
            const bPin = prefs.pinnedChats.includes(b.id) ? 1 : 0;
            return bPin - aPin;
        });

    const archivedChatsList = chats.filter(chat => prefs.archivedChats.includes(chat.id));
    const totalUnreadMessages = chatAreaLockEnabled && !chatAreaUnlocked
        ? 0
        : chats.filter(chat => !lockedChatIds.includes(String(chat.id)) || unlockedChatIds.includes(String(chat.id)))
            .reduce((sum, chat) => sum + Number(chat.unreadCount || 0), 0);
    const hideLockedChat = chat => lockedChatIds.includes(String(chat.id)) && !unlockedChatIds.includes(String(chat.id))
        ? { id: chat.id, name: 'Locked chat', avatar: null, participants: [], lastMessage: null, unreadCount: 0, isGroup: false, isLockedPlaceholder: true }
        : chat;
    const chatAreaVisible = !chatAreaLockEnabled || chatAreaUnlocked;
    const visibleFilteredChats = chatAreaVisible ? filteredChats.map(hideLockedChat) : [];
    const visibleArchivedChats = chatAreaVisible ? archivedChatsList.map(hideLockedChat) : [];
    const chatsVisibleToOtherFeatures = chatAreaVisible
        ? chats.filter(chat => !lockedChatIds.includes(String(chat.id)) || unlockedChatIds.includes(String(chat.id)))
        : [];

    // Refs
    const messagesEndRef = useRef(null);
    const messagesContainerRef = useRef(null);
    const userScrolledUpRef = useRef(false);
    const avatarInputRef = useRef(null);
    const contactDpInputRef = useRef(null);
    const activeChatRef = useRef(activeChat);
    const chatsRef = useRef(chats);
    const messageRefsMap = useRef({});
    const businessAutomationRef = useRef(null);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        if (params.get('ref') || params.get('shop')) setShowShoppingMarketplace(true);
    }, []);

    // Decryption helpers
    const decryptMessageForCurrentUser = useCallback(async (message) => {
        if (!privateKey || !user) return message;
        const isEncrypted = isEncryptedPayload(message.content);
        if (!isEncrypted) return { ...message, encryptedContent: false };
        try {
            const decrypted = await decryptEnvelope(privateKey, user.id, message.content);
            let readableContent = decrypted;
            let encryptedMedia = false;
            if (isEncryptedMediaDescriptor(decrypted)) {
                readableContent = await decryptMediaDescriptor(privateKey, user.id, decrypted);
                encryptedMedia = true;
            }
            return { ...message, encryptedContent: true, encryptedMedia, content: readableContent };
        } catch (err) {
            console.error("Failed to decrypt message:", message.id, err);
            return { ...message, encryptedContent: true, content: "[Decryption failed]" };
        }
    }, [privateKey, user]);

    const decryptMessagesForCurrentUser = useCallback(async (incomingMessages) => {
        return Promise.all(incomingMessages.map(decryptMessageForCurrentUser));
    }, [decryptMessageForCurrentUser]);

    // Fetch chats
    const fetchChats = useCallback(async ({ restoreActive = false } = {}) => {
        if (!token) return [];
        try {
            const res = await axios.get('/api/chats', {
                headers: { Authorization: `Bearer ${token}` }
            });
            const normalizedChats = await Promise.all(res.data.map(async chat => {
                let lastMessageContent = chat.lastMessage.content;
                if (isEncryptedPayload(lastMessageContent)) {
                    lastMessageContent = privateKey && user
                        ? await decryptEnvelope(privateKey, user.id, lastMessageContent)
                        : 'Encrypted message';
                }
                return {
                    ...chat,
                    lastMessage: {
                        ...chat.lastMessage,
                        content: lastMessageContent
                    }
                };
            }));
            setChats(normalizedChats);
            if (restoreActive) {
                const savedChatId = localStorage.getItem('activeChatId');
                if (savedChatId) {
                    const found = normalizedChats.find(c => c.id === parseInt(savedChatId, 10));
                    if (found) setActiveChat(found);
                }
            }
            return normalizedChats;
        } catch (err) {
            console.error(err);
            return [];
        } finally {
            setLoadingChats(false);
            setChatsResolved(true);
        }
    }, [token, privateKey, user]);

    // Group Management Hook
    const groups = useGroupDetails({
        token,
        visibleActiveChat,
        fetchChats,
        setActiveChat,
        openChat: navigateToChat,
        setChats,
        setShowSearchModal
    });

    // Call Manager Hook
    const calls = useCallManager({
        socket,
        user,
        chats,
        activeChat,
        setActiveChat,
        openChat: navigateToChat,
        fetchChats
    });

    const scheduleMessage = useScheduledMessageSender({
        chat: visibleActiveChat, userId: user?.id, publicKey, token,
        onContactKeyChanged: () => setShowEncryptionInfo(true),
    });

    const receiveNotification = useCallback(notification => {
        setNotifications(previous => [notification, ...previous]);
        setUnreadCount(count => count + 1);
    }, []);
    useRealtimeNotifications({ socket, onNotification: receiveNotification });

    useEffect(() => { activeChatRef.current = activeChat; }, [activeChat]);
    useEffect(() => { chatsRef.current = chats; }, [chats]);

    const handleStatusGroupsChange = useCallback((statusGroups) => {
        setStoryUserIds(statusGroups.map(group => group.user?.id).filter(Boolean));
    }, []);

    // Offline queue processing
    const processQueue = useCallback(async () => {
        if (!navigator.onLine || !socket || !socket.connected || !publicKey) return;
        await processOfflineQueue(user.id, async (msg) => {
            const chat = chatsRef.current.find(c => String(c.id) === String(msg.chatId));
            if (!chat) throw new Error('Queued chat is no longer available');

            const recipientKeyEntries = await Promise.all(chat.participants.map(async participant => {
                const isCurrentUser = sameUserId(participant.id, user.id);
                const participantPublicKey = isCurrentUser ? publicKey : participant.publicKey;
                if (!participantPublicKey) throw new Error('A participant encryption key is unavailable');
                if (!isCurrentUser) await assertPinnedPublicKey(participant.id, participantPublicKey);
                return [participant.id, participantPublicKey];
            }));
            const recipientPublicKeys = Object.fromEntries(recipientKeyEntries);

            const encryptedContent = isEncryptedPayload(msg.content)
                ? msg.content
                : await encryptForRecipients(recipientPublicKeys, msg.content);

            await emitWithAcknowledgement(socket, 'send_message', {
                chatId: msg.chatId,
                clientMessageId: msg.tempId,
                assetId: msg.assetId || null,
                content: encryptedContent,
                type: msg.type,
                ttl: msg.disappearingTtl,
                snapMode: Boolean(msg.snapMode),
                replyToId: msg.replyTo?.id || null,
                replyContent: null,
                replySenderName: null
            });
        });
    }, [socket, publicKey, user]);

    useEffect(() => {
        const timer = window.setInterval(() => processQueue(), 15000);
        return () => window.clearInterval(timer);
    }, [processQueue]);

    useEffect(() => {
        const handleOnline = () => { setIsOnline(true); processQueue(); };
        const handleOffline = () => { setIsOnline(false); };
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, [processQueue]);

    // Initial chats & blocked users
    useEffect(() => {
        if (token) fetchChats();
    }, [token, fetchChats]);

    useEffect(() => {
        if (!token) return;
        axios.get('/api/user/blocked', { headers: { Authorization: `Bearer ${token}` } })
            .then(r => setBlockedUsers(r.data))
            .catch(() => {});
        fetchNotifications();
    }, [token]);

    const fetchNotifications = async () => {
        if (!token) return;
        try {
            const headers = { Authorization: `Bearer ${token}` };
            const [res, birthdays] = await Promise.all([
                axios.get('/api/notifications', { headers }),
                axios.get('/api/contacts/birthdays', { headers }).catch(() => ({ data: [] }))
            ]);
            const merged = [...birthdays.data, ...res.data];
            setNotifications(merged);
            setUnreadCount(merged.filter(n => !n.isRead).length);
        } catch (err) { console.error(err); }
    };

    const handleBirthdayWish = async (notification) => {
        try {
            const res = await axios.post(`/api/users/${notification.targetId}/birthday-wish`, {}, { headers: { Authorization: `Bearer ${token}` } });
            alert(res.data.message || 'Birthday wish sent!');
            setNotifications(items => items.filter(item => item.id !== notification.id));
        } catch (err) { alert(err.response?.data?.error || 'Could not send birthday wish'); }
    };

    const handleMarkAllRead = async () => {
        if (!token) return;
        try {
            await axios.post('/api/notifications/read', {}, { headers: { Authorization: `Bearer ${token}` } });
            setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
            setUnreadCount(0);
        } catch (err) { console.error(err); }
    };

    const handleMarkSingleRead = async (notifId) => {
        try {
            await axios.post(`/api/notifications/${notifId}/read`, {}, { headers: { Authorization: `Bearer ${token}` } });
            setNotifications(prev => prev.map(n => n.id === notifId ? { ...n, isRead: true } : n));
            setUnreadCount(prev => Math.max(0, prev - 1));
        } catch (err) { console.error(err); }
    };

    // Active chat persistence & preferences
    useEffect(() => {
        if (activeChat) {
            localStorage.setItem('activeChatId', activeChat.id);
            setChats(prev => prev.map(chat => chat.id === activeChat.id ? { ...chat, unreadCount: 0 } : chat));
        }
    }, [activeChat]);

    useEffect(() => {
        const handleAreaLockChange = event => {
            if (event.detail?.userId && String(event.detail.userId) !== String(user?.id)) return;
            const enabled = Boolean(event.detail?.enabled);
            setChatAreaLockEnabled(enabled);
            setChatAreaUnlocked(false);
            if (enabled) {
                setActiveChat(null);
                localStorage.removeItem('activeChatId');
                nav.navigateToView('social');
            }
        };
        const handleChatLocksChange = event => {
            if (event.detail?.userId && String(event.detail.userId) !== String(user?.id)) return;
            setLockedChatIds(Array.isArray(event.detail?.ids) ? event.detail.ids.map(String) : []);
        };
        window.addEventListener('chat-area-lock-changed', handleAreaLockChange);
        window.addEventListener('chat-locks-changed', handleChatLocksChange);
        return () => {
            window.removeEventListener('chat-area-lock-changed', handleAreaLockChange);
            window.removeEventListener('chat-locks-changed', handleChatLocksChange);
        };
    }, [user?.id, nav.navigateToView]);

    useEffect(() => {
        setLockedChatIds(() => {
            try { return JSON.parse(localStorage.getItem(`chat_locked_ids_${localLockUserKey}`) || '[]').map(String); } catch { return []; }
        });
        setChatAreaLockEnabled(localStorage.getItem(`chat_area_lock_enabled_${localLockUserKey}`) === '1');
        setUnlockedChatIds([]);
        setChatAreaUnlocked(false);
    }, [localLockUserKey]);

    // Keep selected conversations addressable and restore them from a shared URL.
    useEffect(() => {
        const chatRouteId = pathname.match(/^\/(?:chats|direct\/t)\/([^/]+)/)?.[1] || null;
        const previousId = previousChatRouteId.current;
        if (previousId && previousId !== chatRouteId && lockedChatIds.includes(String(previousId))) {
            setUnlockedChatIds(ids => ids.filter(id => id !== String(previousId)));
        }
        previousChatRouteId.current = chatRouteId;
        const onChatRoute = pathname === '/chats' || Boolean(routeChatId);
        const routeChat = routeChatId ? chats.find(chat => String(chat.id) === String(routeChatId)) : activeChat;
        if (onChatRoute && chatAreaLockEnabled && !chatAreaUnlocked) {
            setPendingProtectedChat(routeChat || null);
            setPrivacyUnlockRequest({ type: 'area' });
            setPrivacyPin(''); setPrivacyPinError('');
            setActiveChat(null);
            localStorage.removeItem('activeChatId');
            nav.navigateToView('social');
            previousPathname.current = pathname;
            return;
        }
        if (onChatRoute && routeChat && lockedChatIds.includes(String(routeChat.id)) && !unlockedChatIds.includes(String(routeChat.id))) {
            setPendingProtectedChat(routeChat);
            setPrivacyUnlockRequest({ type: 'chat' });
            setPrivacyPin(''); setPrivacyPinError('');
            setActiveChat(null);
            localStorage.removeItem('activeChatId');
            nav.navigateToView('social');
            previousPathname.current = pathname;
            return;
        }
        if (routeChatId) {
            const selected = chats.find(chat => String(chat.id) === routeChatId);
            if (selected && String(activeChat?.id) !== routeChatId) setActiveChat(selected);
            else if (!selected && chatsResolved) {
                setActiveChat(null);
                localStorage.removeItem('activeChatId');
                navigate('/chats', { replace: true });
            }
            previousPathname.current = pathname;
            return;
        }
        const wasChatRoute = previousPathname.current === '/chats' || previousPathname.current.startsWith('/chats/') || previousPathname.current.startsWith('/direct/t/');
        const isChatRoute = pathname === '/chats' || pathname.startsWith('/chats/') || pathname.startsWith('/direct/t/');
        if (wasChatRoute && !isChatRoute) {
            setActiveChat(null);
            localStorage.removeItem('activeChatId');
            if (chatAreaLockEnabled) setChatAreaUnlocked(false);
        } else if (activeChat && pathname !== directChatPath(activeChat.id)) {
            navigate(directChatPath(activeChat.id));
        }
        previousPathname.current = pathname;
    }, [routeChatId, chats, activeChat, chatsResolved, pathname, navigate, chatAreaLockEnabled, chatAreaUnlocked, lockedChatIds, unlockedChatIds, nav.navigateToView]);

    useEffect(() => {
        if (user?.id && chats && chats.length > 0) {
            try { saveChatMetadata(user.id, chats); } catch (e) { console.error("Failed to cache chats", e); }
        }
    }, [chats, user?.id]);

    useEffect(() => {
        setShowBioBanner(true);
    }, [activeChat]);

    useEffect(() => {
        if (activeChat) {
            const stored = localStorage.getItem(`chat_translation_lang_${activeChat.id}`) || '';
            setChatTranslationLang(stored);
            setDisappearingTtl(Number(localStorage.getItem(`chat_disappearing_ttl_${activeChat.id}`) || 0));
            const savedSnapMode = localStorage.getItem(`chat_snap_mode_${activeChat.id}`);
            setSnapMode(Boolean(activeChat.snapMode) || (savedSnapMode === null ? localStorage.getItem('snap_mode_default') === '1' : savedSnapMode === '1'));
        } else {
            setChatTranslationLang('');
            setDisappearingTtl(0);
            setSnapMode(false);
            setLiveNoteEnabled(false);
        }
    }, [activeChat?.id]);

    useEffect(() => {
        const chatId = activeChat?.id || null;
        const previous = liveNoteSessionRef.current;
        if (previous.enabled && previous.chatId && previous.chatId !== chatId) {
            window.clearTimeout(liveNoteTimerRef.current);
            liveNoteSequenceRef.current += 1;
            socket?.emit('live_note_end', { chatId: previous.chatId });
        }
        const enabled = chatId ? localStorage.getItem(`chat_live_note_${chatId}`) === '1' : false;
        setLiveNoteEnabled(enabled);
        liveNoteSessionRef.current = { chatId, enabled };
    }, [activeChat?.id, socket]);

    useEffect(() => () => {
        window.clearTimeout(liveNoteTimerRef.current);
        const session = liveNoteSessionRef.current;
        if (session.enabled && session.chatId) socket?.emit('live_note_end', { chatId: session.chatId });
    }, [socket]);

    const updateDisappearingTtl = (value) => {
        const ttl = value === 'custom' ? 'custom' : Number(value);
        setDisappearingTtl(ttl);
        if (visibleActiveChat) localStorage.setItem(`chat_disappearing_ttl_${visibleActiveChat.id}`, String(ttl));
    };

    const updateSnapMode = (enabled) => {
        setSnapMode(enabled);
        if (visibleActiveChat) localStorage.setItem(`chat_snap_mode_${visibleActiveChat.id}`, enabled ? '1' : '0');
        if (visibleActiveChat?.id) socket?.emit('set_snap_mode', { chatId: visibleActiveChat.id, enabled });
    };

    const updateLiveNote = enabled => {
        const chatId = visibleActiveChat?.id;
        if (!chatId) return;
        const next = Boolean(enabled);
        setLiveNoteEnabled(next);
        localStorage.setItem(`chat_live_note_${chatId}`, next ? '1' : '0');
        liveNoteSessionRef.current = { chatId, enabled: next };
        if (!next) {
            window.clearTimeout(liveNoteTimerRef.current);
            liveNoteSequenceRef.current += 1;
            socket?.emit('live_note_end', { chatId });
        }
    };

    const handleLiveNoteDraft = (text, kind = 'text') => {
        const chat = activeChatRef.current;
        if (!liveNoteEnabled || !socket?.connected || !chat || !publicKey || !user) return;
        window.clearTimeout(liveNoteTimerRef.current);
        const sequence = ++liveNoteSequenceRef.current;
        const draft = kind === 'drawing' ? JSON.stringify(text || {}) : String(text || '').slice(0, 2000);
        if ((kind === 'drawing' && (!text || (!text.background && !text.actions?.length))) || !draft.trim() || draft === '{}') {
            socket.emit('live_note_end', { chatId: chat.id });
            return;
        }
        if (kind === 'drawing' && draft.length > 5500) {
            console.warn('Could not share live drawing: preview is too large.');
            return;
        }
        liveNoteTimerRef.current = window.setTimeout(async () => {
            if (sequence !== liveNoteSequenceRef.current || !liveNoteSessionRef.current.enabled || liveNoteSessionRef.current.chatId !== chat.id) return;
            try {
                const recipientEntries = await Promise.all((chat.participants || []).map(async participant => {
                    const isCurrentUser = sameUserId(participant.id, user.id);
                    const participantPublicKey = isCurrentUser ? publicKey : participant.publicKey;
                    if (!participantPublicKey) throw new Error('A chat participant encryption key is unavailable');
                    if (!isCurrentUser) await assertPinnedPublicKey(participant.id, participantPublicKey);
                    return [participant.id, participantPublicKey];
                }));
                const content = await encryptForRecipients(Object.fromEntries(recipientEntries), draft);
                if (sequence === liveNoteSequenceRef.current && liveNoteSessionRef.current.enabled && liveNoteSessionRef.current.chatId === chat.id) {
                    socket.emit('live_note_update', { chatId: chat.id, content, kind });
                }
            } catch (error) { console.warn('Could not share encrypted live note:', error.message); }
        }, kind === 'drawing' ? 0 : 250);
    };

    const ringChatBell = async (message, voiceData = '') => {
        if (!socket?.connected || !visibleActiveChat?.id) throw new Error('Connect to chat to ring the bell.');
        const result = await emitWithAcknowledgement(socket, 'ring_chat_bell', {
            chatId: visibleActiveChat.id,
            message: String(message || '').slice(0, 120),
            voiceData: String(voiceData || ''),
        });
        if (!result?.ok) throw new Error(result?.error || 'Could not ring the bell.');
    };

    // Snap & TTL timer
    useEffect(() => {
        const timer = window.setInterval(() => {
            const now = Date.now();
            setMessages(current => current.filter(message => {
                if (message.snapMode) {
                    return !message.snapExpiresAt || now < new Date(message.snapExpiresAt).getTime();
                }
                const lifetime = Number(message.ttl || 0);
                return !lifetime || now - new Date(message.timestamp).getTime() < lifetime * 1000;
            }));
        }, 1000);
        return () => window.clearInterval(timer);
    }, []);

    // Snap protection
    useEffect(() => {
        if (!snapMode) return;
        const blockCaptureShortcut = event => {
            const captureShortcut = event.key === 'PrintScreen' || ((event.metaKey || event.ctrlKey) && event.shiftKey && ['3', '4', '5', 's', 'S'].includes(event.key));
            if (!captureShortcut) return;
            event.preventDefault();
            navigator.clipboard?.writeText('').catch(() => {});
        };
        const preventSnapActions = event => event.preventDefault();
        const updateCaptureShield = () => {
            document.body.classList.toggle('snap-capture-shield', document.hidden || !document.hasFocus());
        };
        document.addEventListener('keydown', blockCaptureShortcut, true);
        document.addEventListener('contextmenu', preventSnapActions, true);
        document.addEventListener('copy', preventSnapActions, true);
        document.addEventListener('dragstart', preventSnapActions, true);
        document.addEventListener('visibilitychange', updateCaptureShield, true);
        window.addEventListener('blur', updateCaptureShield, true);
        window.addEventListener('focus', updateCaptureShield, true);
        document.body.classList.add('snap-mode-active');
        return () => {
            document.removeEventListener('keydown', blockCaptureShortcut, true);
            document.removeEventListener('contextmenu', preventSnapActions, true);
            document.removeEventListener('copy', preventSnapActions, true);
            document.removeEventListener('dragstart', preventSnapActions, true);
            document.removeEventListener('visibilitychange', updateCaptureShield, true);
            window.removeEventListener('blur', updateCaptureShield, true);
            window.removeEventListener('focus', updateCaptureShield, true);
            document.body.classList.remove('snap-mode-active');
            document.body.classList.remove('snap-capture-shield');
        };
    }, [snapMode]);

    useEffect(() => {
        if (showInfoPanel && visibleActiveChat?.isGroup && visibleActiveChat.groupAdminId === user?.id) {
            groups.fetchGroupRequests(visibleActiveChat.id);
        }
    }, [showInfoPanel, visibleActiveChat?.id, visibleActiveChat?.isGroup, visibleActiveChat?.groupAdminId, user?.id]);

    // Socket events
    useEffect(() => {
        if (!socket) return;
        if (user) socket.emit('join_room', { room: 'global', userId: user.id });
        if (socket.connected) processQueue();

        socket.on('connect', () => {
            processQueue();
            fetchChats();
        });

        socket.on('snap_mode_update', ({ chatId, enabled, snapExpiresAt, initiatedBy, initiatorName }) => {
            setChatSnapMediaExpiry(chatId, enabled ? null : snapExpiresAt).catch(() => {});
            localStorage.setItem(`chat_snap_mode_${chatId}`, enabled ? '1' : '0');
            setChats(current => current.map(chat => chat.id === chatId ? { ...chat, snapMode: enabled } : chat));
            setActiveChat(current => current?.id === chatId ? { ...current, snapMode: enabled } : current);
            if (!enabled && snapExpiresAt && activeChatRef.current?.id === chatId) {
                setMessages(current => current.map(message => message.snapMode && !message.snapExpiresAt
                    ? { ...message, snapExpiresAt }
                    : message));
            }
            if (activeChatRef.current?.id === chatId) setSnapMode(enabled);
            if (enabled && Number(initiatedBy) !== Number(user.id)) {
                const affectedChat = chatsRef.current.find(chat => String(chat.id) === String(chatId));
                setSnapNotice({
                    chatId,
                    title: 'Snap Mode started',
                    message: `${initiatorName || affectedChat?.name || 'A participant'} started Snap Mode. Previous normal chat content is hidden, and capture and download restrictions apply to this session.`,
                });
            }
        });

        socket.on('snap_transfer_incoming', payload => {
            receiveSnapVideoDirect({ socket, payload }).catch(error => {
                console.warn('Direct Snap video receive failed:', error.message);
            });
        });

        socket.on('live_note_preview', async payload => {
            if (!payload?.chatId || !payload?.userId || !payload?.content || !privateKey || !user) return;
            try {
                const text = await decryptEnvelope(privateKey, user.id, payload.content);
                if (typeof text !== 'string') return;
                const kind = payload.kind === 'drawing' ? 'drawing' : 'text';
                let drawing = null;
                if (kind === 'drawing') {
                    try { drawing = JSON.parse(text); } catch { return; }
                    if (!drawing || !Array.isArray(drawing.actions)) return;
                }
                const chatId = payload.chatId;
                const senderId = payload.userId;
                const updatedAt = Date.now();
                const key = `${chatId}:${senderId}`;
                window.clearTimeout(liveNoteExpiryRef.current[key]);
                setLiveNotePreviews(current => ({ ...current, [chatId]: {
                    ...(current[chatId] || {}), [senderId]: { userId: senderId, username: payload.username || 'Someone', text: kind === 'text' ? text : '', kind, drawing, updatedAt },
                } }));
                liveNoteExpiryRef.current[key] = window.setTimeout(() => {
                    setLiveNotePreviews(current => {
                        if (current[chatId]?.[senderId]?.updatedAt !== updatedAt) return current;
                        const nextChat = { ...current[chatId] }; delete nextChat[senderId];
                        const next = { ...current }; if (Object.keys(nextChat).length) next[chatId] = nextChat; else delete next[chatId];
                        return next;
                    });
                }, 8000);
            } catch { /* Ignore live previews that cannot be decrypted for this account. */ }
        });
        socket.on('live_note_end', ({ chatId, userId }) => {
            if (!chatId || !userId) return;
            window.clearTimeout(liveNoteExpiryRef.current[`${chatId}:${userId}`]);
            setLiveNotePreviews(current => {
                if (!current[chatId]?.[userId]) return current;
                const nextChat = { ...current[chatId] }; delete nextChat[userId];
                const next = { ...current }; if (Object.keys(nextChat).length) next[chatId] = nextChat; else delete next[chatId];
                return next;
            });
        });
        socket.on('chat_bell_ringing', bell => {
            if (!bell?.bellId) return;
            setIncomingBells(current => current.some(item => item.bellId === bell.bellId) ? current : [...current, bell]);
        });

        socket.on('receive_message', async (newMsg) => {
            upsertEncryptedMessage(user.id, newMsg.chatId, newMsg);
            const readableMsg = await decryptMessageForCurrentUser(newMsg);

            const automation = businessAutomationRef.current;
            if (automation?.enabled && readableMsg.senderId !== user.id && readableMsg.type !== 'business_auto_reply') {
                const chat = chatsRef.current.find(item => item.id === readableMsg.chatId);
                if (chat?.participants?.length === 2) {
                    let autoReplyClaimed = false;
                    let aiReply = '';
                    try {
                        const claim = await axios.post('/api/business/automation/claim', {
                            messageId: readableMsg.id,
                            customerMessage: automation.aiEnabled && readableMsg.type === 'text' ? readableMsg.content : undefined,
                        }, { headers: { Authorization: `Bearer ${token}` } });
                        autoReplyClaimed = Boolean(claim.data.claimed);
                        aiReply = String(claim.data.reply || '').trim();
                    } catch (error) {
                        console.error('Could not claim business auto reply', error);
                    }
                    if (autoReplyClaimed) {
                        let autoReply = aiReply || automation.welcomeMessage || 'Thanks for contacting us. How can we help?';
                        const incomingText = String(readableMsg.content || '').toLowerCase();
                        if (!aiReply) {
                            for (const [keyword, reply] of Object.entries(automation.keywordRules || {})) {
                                if (incomingText.includes(keyword.toLowerCase())) { autoReply = reply; break; }
                            }
                            if (automation.aiEnabled) {
                                autoReply = `Shop auto-reply: ${autoReply}`;
                            }
                        }
                        try {
                            const recipientPublicKeys = {};
                            for (const participant of chat.participants) {
                                const isCurrentUser = sameUserId(participant.id, user.id);
                                const key = isCurrentUser ? publicKey : participant.publicKey;
                                if (key) {
                                    if (!isCurrentUser) await assertPinnedPublicKey(participant.id, key);
                                    recipientPublicKeys[participant.id] = key;
                                }
                            }
                            if (Object.keys(recipientPublicKeys).length === chat.participants.length) {
                                const encryptedContent = await encryptForRecipients(recipientPublicKeys, autoReply);
                                socket.emit('send_message', {
                                    chatId: chat.id, content: encryptedContent,
                                    clientMessageId: `business_auto_${crypto.randomUUID?.() || Date.now()}`,
                                    type: 'business_auto_reply', ttl: 0,
                                });
                            }
                        } catch (error) { console.error('Business chatbot reply failed', error); }
                    }
                }
            }

            if (readableMsg.senderId !== user.id) {
                const isMuted = prefs.mutedChats?.includes(readableMsg.chatId);
                playMessageNotification(readableMsg.chatId, { isMuted });
                if (localStorage.getItem('desktop_alerts') !== '0' && 'Notification' in window && Notification.permission === 'granted' && document.hidden) {
                    const chat = chatsRef.current.find(item => item.id === readableMsg.chatId);
                    new Notification(chat?.name || 'Ducor', {
                        body: readableMsg.type === 'text' || readableMsg.type === 'business_auto_reply' ? readableMsg.content : `New ${readableMsg.type || 'message'}`,
                        icon: '/icons/icon-192.png', tag: `chat-${readableMsg.chatId}`
                    });
                }
            }

            if (activeChatRef.current && String(readableMsg.chatId) === String(activeChatRef.current.id)) {
                const shouldFollowMessage = readableMsg.senderId === user.id || !userScrolledUpRef.current;
                if (readableMsg.senderId === user.id) userScrolledUpRef.current = false;
                setMessages(prev => {
                    if (readableMsg.senderId === user.id) {
                        const hasOptimistic = prev.some(m => (
                            m._isOptimistic && String(m.senderId) === String(user.id) && String(m.chatId) === String(readableMsg.chatId) &&
                            (!readableMsg.clientMessageId || m.clientMessageId === readableMsg.clientMessageId)
                        ));
                        if (hasOptimistic) {
                            let replaced = false;
                            return prev.map(m => {
                                const matchingClientId = !readableMsg.clientMessageId || m.clientMessageId === readableMsg.clientMessageId;
                                if (!replaced && matchingClientId && m._isOptimistic && String(m.senderId) === String(user.id) && String(m.chatId) === String(readableMsg.chatId)) {
                                    replaced = true;
                                    return readableMsg;
                                }
                                return m;
                            });
                        }
                    }
                    if (prev.some(message => message.id === readableMsg.id)) return prev;
                    return [...prev, readableMsg];
                });
                if (shouldFollowMessage) window.requestAnimationFrame(() => scrollToBottom());
                if (readableMsg.senderId !== user.id) {
                    socket.emit('mark_read', { chatId: readableMsg.chatId });
                }
            }

            if (!chatsRef.current.some(chat => String(chat.id) === String(readableMsg.chatId))) {
                fetchChats();
                return;
            }

            setChats(prev => {
                const chatIdx = prev.findIndex(c => String(c.id) === String(readableMsg.chatId));
                if (chatIdx === -1) {
                    fetchChats();
                    return prev;
                }
                const updatedChats = [...prev];
                const [targetChat] = updatedChats.splice(chatIdx, 1);
                targetChat.lastMessage = {
                    content: readableMsg.type === 'text' ? readableMsg.content : readableMsg.type,
                    timestamp: readableMsg.timestamp,
                    type: readableMsg.type
                };
                if (String(readableMsg.senderId) !== String(user.id) && String(activeChatRef.current?.id) !== String(readableMsg.chatId)) {
                    targetChat.unreadCount = Number(targetChat.unreadCount || 0) + 1;
                } else if (String(activeChatRef.current?.id) === String(readableMsg.chatId)) {
                    targetChat.unreadCount = 0;
                }
                return [targetChat, ...updatedChats];
            });
        });

        socket.on('message_status_update', ({ messageId, chatId, status, readAt, deliveredAt }) => {
            if (activeChatRef.current && String(chatId) === String(activeChatRef.current.id)) {
                setMessages(prev => prev.map(m => m.id === messageId ? { ...m, status, readAt: readAt || m.readAt, deliveredAt: deliveredAt || m.deliveredAt } : m));
            }
        });

        socket.on('message_edited', async ({ id, chatId, content, editedAt }) => {
            updateEncryptedMessageContent(user.id, chatId, id, content, editedAt);
            if (activeChatRef.current?.id === chatId) {
                const readableContent = isEncryptedPayload(content) && privateKey && user
                    ? await decryptEnvelope(privateKey, user.id, content)
                    : content;
                setMessages(prev => prev.map(m => m.id === id ? { ...m, content: readableContent, editedAt } : m));
            }
        });

        socket.on('message_deleted', ({ id, chatId, deletedAt }) => {
            removeEncryptedMessage(user.id, chatId, id);
            if (activeChatRef.current?.id === chatId) {
                setMessages(prev => prev.map(m => m.id === id ? { ...m, content: '', type: 'deleted', deletedAt } : m));
            }
        });

        socket.on('chat_deleted', ({ chatId }) => {
            clearEncryptedMessageCache(user.id, chatId);
            setChats(prev => prev.filter(c => c.id !== chatId));
            if (activeChatRef.current?.id === chatId) {
                setActiveChat(null);
                localStorage.removeItem('activeChatId');
            }
        });

        socket.on('message_reaction_update', ({ id, chatId, reactions }) => {
            if (activeChatRef.current && String(activeChatRef.current.id) === String(chatId)) {
                const reactionsStr = typeof reactions === 'string' ? reactions : JSON.stringify(reactions);
                setMessages(prev => prev.map(m => String(m.id) === String(id) ? { ...m, reactions: reactionsStr } : m));
            }
        });

        socket.on('message_pin_update', ({ id, chatId, isPinned }) => {
            if (activeChatRef.current?.id === chatId) {
                setMessages(prev => prev.map(m => m.id === id ? { ...m, isPinned } : m));
            }
        });

        socket.on('poll_vote_update', update => {
            setMessages(prev => applyPollVoteUpdate(prev, update));
        });

        socket.on('typing_update', ({ chatId, userId, username, isTyping }) => {
            setTypingUsers(prev => {
                const chatTyping = { ...(prev[chatId] || {}) };
                if (isTyping) chatTyping[userId] = username;
                else delete chatTyping[userId];
                return { ...prev, [chatId]: chatTyping };
            });
        });

        socket.on('presence_update', ({ userId, isOnline: online, lastSeen }) => {
            setChats(prev => prev.map(chat => ({
                ...chat,
                participants: chat.participants.map(participant =>
                    participant.id === userId ? { ...participant, isOnline: online, lastSeen } : participant
                )
            })));
            setActiveChat(prev => prev ? {
                ...prev,
                participants: prev.participants.map(participant =>
                    participant.id === userId ? { ...participant, isOnline: online, lastSeen } : participant
                )
            } : prev);
        });

        socket.on('user_profile_updated', ({ user: updatedUser }) => {
            setChats(prev => prev.map(chat => ({
                ...chat,
                avatar: !chat.isGroup && chat.participants.some(participant => participant.id === updatedUser.id)
                    ? updatedUser.avatar : chat.avatar,
                participants: chat.participants.map(participant =>
                    participant.id === updatedUser.id ? { ...participant, ...updatedUser } : participant
                )
            })));
            setActiveChat(prev => prev ? {
                ...prev,
                avatar: !prev.isGroup && prev.participants.some(participant => participant.id === updatedUser.id)
                    ? updatedUser.avatar : prev.avatar,
                participants: prev.participants.map(participant =>
                    participant.id === updatedUser.id ? { ...participant, ...updatedUser } : participant
                )
            } : prev);
        });

        socket.on('audience_avatar_updated', ({ ownerId, avatar }) => {
            setChats(prev => prev.map(chat => {
                if (chat.isGroup || !chat.participants?.some(participant => participant.id === ownerId)) return chat;
                return {
                    ...chat,
                    avatar,
                    participants: chat.participants.map(participant => participant.id === ownerId ? { ...participant, avatar } : participant)
                };
            }));
            setActiveChat(prev => {
                if (!prev || prev.isGroup || !prev.participants?.some(participant => participant.id === ownerId)) return prev;
                return {
                    ...prev,
                    avatar,
                    participants: prev.participants.map(participant => participant.id === ownerId ? { ...participant, avatar } : participant)
                };
            });
        });

        socket.on('live_location_update', ({ chatId, userId, lat, lng }) => {
            if (activeChatRef.current?.id === chatId) {
                setMessages(prev => applyLiveLocationUpdate(prev, { userId, lat, lng }));
            }
        });

        return () => {
            socket.off('connect');
            socket.off('poll_vote_update');
            socket.off('receive_message');
            socket.off('presence_update');
            socket.off('user_profile_updated');
            socket.off('audience_avatar_updated');
            socket.off('message_status_update');
            socket.off('message_edited');
            socket.off('message_deleted');
            socket.off('chat_deleted');
            socket.off('message_reaction_update');
            socket.off('message_pin_update');
            socket.off('snap_mode_update');
            socket.off('live_note_preview');
            socket.off('snap_transfer_incoming');
            socket.off('live_note_end');
            socket.off('chat_bell_ringing');
            socket.off('typing_update');
            socket.off('live_location_update');
        };
    }, [socket, user, publicKey, privateKey, fetchChats, decryptMessageForCurrentUser, processQueue]);

    // Active chat messages loader
    useEffect(() => {
        if (!activeChat) {
            setMessages([]);
            return;
        }
        setMessages([]);
        userScrolledUpRef.current = false;
        let cancelled = false;

        const loadCachedMessages = async () => {
            if (!privateKey || !user?.id) return;
            const cached = loadEncryptedMessages(user.id, activeChat.id);
            if (!cached.length) return;
            const decrypted = await decryptMessagesForCurrentUser(cached);
            if (!cancelled) {
                setMessages(decrypted);
                setTimeout(() => scrollToBottom('auto'), 50);
            }
        };
        loadCachedMessages();

        const fetchMessages = async () => {
            if (!privateKey) return;
            try {
                const res = await axios.get(`/api/chats/${activeChat.id}/messages`, {
                    headers: { Authorization: `Bearer ${token}` }
                });
                if (cancelled) return;
                const decrypted = await decryptMessagesForCurrentUser(res.data);
                if (cancelled) return;
                setMessages(decrypted);
                saveEncryptedMessages(user?.id, activeChat.id, res.data);
                window.requestAnimationFrame(() => scrollToBottom('auto'));
                socket?.emit('join_room', { room: activeChat.id });
                socket?.emit('mark_read', { chatId: activeChat.id });
            } catch (err) { console.error(err); }
        };
        fetchMessages();
        return () => { cancelled = true; };
    }, [activeChat?.id, token, socket, privateKey, user?.id, decryptMessagesForCurrentUser]);

    // Business automation refresh
    useEffect(() => {
        if (!token) return;
        const refreshAutomation = () => axios.get('/api/business/me', { headers: { Authorization: `Bearer ${token}` } })
            .then(response => { businessAutomationRef.current = response.data.automation || null; })
            .catch(() => { businessAutomationRef.current = null; });
        refreshAutomation();
        window.addEventListener('cheetchat-business-automation-updated', refreshAutomation);
        return () => window.removeEventListener('cheetchat-business-automation-updated', refreshAutomation);
    }, [token]);

    const scrollToBottom = (behavior = 'smooth') => {
        messagesEndRef.current?.scrollIntoView({ behavior, block: 'end' });
        userScrolledUpRef.current = false;
    };

    useEffect(() => {
        if (messages.length > 0 && !userScrolledUpRef.current) {
            const frame = window.requestAnimationFrame(() => scrollToBottom());
            return () => window.cancelAnimationFrame(frame);
        }
    }, [messages.length]);

    // Send message
    const handleSendMessage = async (text, type = 'text', replyMsg = null, ttl = 0, assetId = null, directSnapVideo = false) => {
        ttl = Number(ttl || 0);
        if (!activeChat?.id || !user?.id) return false;
        if (directSnapVideo && (!navigator.onLine || !socket?.connected)) {
            alert('The direct video arrived, but the chat connection ended. Reconnect to finish sending the message.');
            return false;
        }
        const participants = Array.isArray(activeChat.participants)
            ? activeChat.participants.filter(participant => participant?.id)
            : [];
        if (participants.length === 0) {
            alert('Chat information is still loading. Please try again in a moment.');
            return false;
        }

        const tempId = `temp_${Date.now()}_${Math.random()}`;
        const optimisticMsg = {
            id: tempId,
            chatId: activeChat.id,
            senderId: user.id,
            senderName: user.username || 'Ducor user',
            content: text,
            type,
            status: 'sending',
            timestamp: new Date().toISOString(),
            replyToId: replyMsg?.id || null,
            replyContent: replyMsg ? (replyMsg.type !== 'text' ? replyMsg.type : replyMsg.content) : null,
            replySenderName: replyMsg?.senderName || null,
            reactions: {},
            isPinned: false,
            _isOptimistic: true,
            clientMessageId: tempId,
            assetId,
            ttl,
            snapMode
        };
        userScrolledUpRef.current = false;
        setMessages(prev => [...prev, optimisticMsg]);
        scrollToBottom();
        setReplyTo(null);

        setChats(prev => {
            const chatIdx = prev.findIndex(c => c.id === activeChat.id);
            if (chatIdx === -1) return prev;
            const updatedChats = [...prev];
            const [targetChat] = updatedChats.splice(chatIdx, 1);
            targetChat.lastMessage = {
                content: type === 'text' ? text : type,
                timestamp: optimisticMsg.timestamp,
                type
            };
            return [targetChat, ...updatedChats];
        });

        if (!privateKey || !publicKey) {
            setMessages(prev => prev.map(message => message.id === tempId ? { ...message, status: 'failed' } : message));
            alert("Encryption keys are still loading. Please try again in a moment.");
            return false;
        }

        let encryptedContent = null;
        try {
            const recipientKeyEntries = await Promise.all(participants.map(async participant => {
                const isCurrentUser = sameUserId(participant.id, user.id);
                const participantPublicKey = isCurrentUser ? publicKey : participant.publicKey;
                if (!participantPublicKey) throw new Error('A participant encryption key is unavailable');
                if (!isCurrentUser) await assertPinnedPublicKey(participant.id, participantPublicKey);
                return [participant.id, participantPublicKey];
            }));
            const recipientPublicKeys = Object.fromEntries(recipientKeyEntries);

            encryptedContent = await encryptForRecipients(recipientPublicKeys, text);

            if (!navigator.onLine || !socket || !socket.connected) {
                if (directSnapVideo) {
                    setMessages(prev => prev.map(message => message.id === tempId ? { ...message, status: 'failed' } : message));
                    return false;
                }
                enqueueOfflineMessage(user.id, activeChat.id, encryptedContent, type, replyMsg, ttl, tempId, assetId, null, snapMode);
                setMessages(prev => prev.map(message => message.id === tempId ? { ...message, status: 'queued' } : message));
                return true;
            }

            const acknowledgement = await emitWithAcknowledgement(socket, 'send_message', {
                chatId: activeChat.id,
                clientMessageId: tempId,
                assetId,
                content: encryptedContent,
                type,
                ttl,
                snapMode,
                directSnapVideo,
                replyToId: replyMsg?.id || null,
                replyContent: null,
                replySenderName: null
            });
            setMessages(prev => prev.map(message => message.id === tempId
                ? { ...message, id: acknowledgement.messageId, status: 'sent', _isOptimistic: false }
                : message));
            return true;
        } catch (err) {
            if (err.code === 'CONTACT_KEY_CHANGED') {
                setMessages(prev => prev.filter(message => message.id !== tempId));
                setShowEncryptionInfo(true);
                return false;
            }
            if (err.retryable !== false && encryptedContent) {
                enqueueOfflineMessage(user.id, activeChat.id, encryptedContent, type, replyMsg, ttl, tempId, assetId, null, snapMode);
            }
            setMessages(prev => prev.map(m => m.id === tempId ? {
                ...m, status: err.retryable === false || !encryptedContent ? 'failed' : 'queued'
            } : m));
            console.error('Send failed:', err);
            return Boolean(encryptedContent && err.retryable !== false);
        }
    };

    // Upload handler
    const handleUpload = async (file, preferredType = null) => {
        if (!token) { logout(); return; }
        const maxSize = 100 * 1024 * 1024;
        const safeTransportSize = 24 * 1024 * 1024;
        const category = getFileCategory(file);
        const originalSize = file.size;
        const directSnap = category === 'video' && !activeChat?.isGroup && activeChat?.snapMode === true;
        const largeSnap = directSnap && file.size > maxSize;
        if (largeSnap && file.size > MAX_SNAP_VIDEO_BYTES) {
            alert('Direct Snap videos are limited to 15 GiB.');
            return;
        }
        let fileToUpload = file;
        const sendHd = localStorage.getItem('hd_media') === '1';
        const dataSaver = localStorage.getItem('data_saver') === '1';

        try {
            const oversizedHdMedia = sendHd && ((category === 'video' && file.size > 24 * 1024 * 1024) || (category === 'image' && file.size > 9 * 1024 * 1024));
            if (largeSnap) {
                setUploadProgress({ fileName: file.name, stage: 'Preparing direct Snap video…', percent: 5, originalSize, compressedSize: originalSize });
            } else if (sendHd && !oversizedHdMedia && (category === 'image' || category === 'video')) {
                setUploadProgress({ fileName: file.name, stage: 'HD original selected. Uploading…', percent: 5, originalSize, compressedSize: originalSize });
            } else if (category === 'image') {
                setUploadProgress({ fileName: file.name, stage: oversizedHdMedia ? 'Creating HD upload copy…' : 'Compressing image...', percent: 10, originalSize, compressedSize: null });
                fileToUpload = await compressImage(file, dataSaver
                    ? { maxWidth: 960, maxHeight: 960, quality: 0.62 }
                    : oversizedHdMedia ? { maxWidth: 3840, maxHeight: 3840, quality: 0.9 } : undefined);
                setUploadProgress(prev => ({
                    ...prev,
                    stage: 'Image compressed! Uploading...',
                    percent: 30,
                    compressedSize: fileToUpload.size
                }));
            } else if (category === 'video') {
                const duration = await readVideoDuration(file);
                const sizeBoundBitrate = duration > 0 ? Math.floor((safeTransportSize * 8) / duration) : 8_000_000;
                const transportBitrate = dataSaver ? 650_000 : Math.max(150_000, Math.min(oversizedHdMedia ? 12_000_000 : 1_200_000, sizeBoundBitrate));
                setUploadProgress({ fileName: file.name, stage: oversizedHdMedia ? 'Creating high-quality upload copy…' : 'Compressing video...', percent: 5, originalSize, compressedSize: null });
                fileToUpload = await compressVideo(file, {
                    videoBitsPerSecond: transportBitrate,
                    onProgress: (p) => setUploadProgress(prev => ({
                        ...prev,
                        stage: `Compressing video... ${Math.round(p)}%`,
                        percent: Math.round(p * 0.5)
                    }))
                });
                setUploadProgress(prev => ({
                    ...prev,
                    stage: 'Video compressed! Uploading...',
                    percent: 55,
                    compressedSize: fileToUpload.size
                }));
            } else {
                setUploadProgress({ fileName: file.name, stage: 'Preparing upload...', percent: 5, originalSize, compressedSize: null });
            }
        } catch (compressErr) {
            console.warn('Compression failed, using original:', compressErr);
            fileToUpload = file;
        }

        if (!largeSnap && fileToUpload.size > maxSize) {
            setUploadProgress(null);
            alert('The original recording is saved in your gallery, but its upload copy is still over 100 MB. Try sharing a shorter clip.');
            return;
        }

        const participants = Array.isArray(activeChat?.participants)
            ? activeChat.participants.filter(participant => participant?.id)
            : [];
        if (!privateKey || !publicKey || participants.length === 0) {
            setUploadProgress(null);
            alert('Encryption keys or chat members are still loading. Please try again.');
            return;
        }
        const recipientPublicKeys = {};
        try {
            for (const participant of participants) {
                const isCurrentUser = sameUserId(participant.id, user.id);
                const participantKey = isCurrentUser ? publicKey : participant.publicKey;
                if (!participantKey) throw new Error('A participant encryption key is unavailable');
                if (!isCurrentUser) await assertPinnedPublicKey(participant.id, participantKey);
                recipientPublicKeys[participant.id] = participantKey;
            }
        } catch (error) {
            setUploadProgress(null);
            if (error.code === 'CONTACT_KEY_CHANGED') {
                setShowEncryptionInfo(true);
                return;
            }
            alert(error.message);
            return;
        }

        const formData = new FormData();
        try {
            setUploadProgress(prev => ({ ...prev, stage: 'End-to-end encrypting…', percent: Math.max(prev?.percent || 5, 60) }));
            if (directSnap) {
                const recipient = participants.find(participant => !sameUserId(participant.id, user.id));
                if (!recipient) throw new Error('Direct Snap video requires a one-to-one chat.');
                const transferId = crypto.randomUUID();
                let lastEncryptionProgress = -1;
                const encryptedMedia = largeSnap
                    ? await encryptLargeSnapVideo(recipientPublicKeys, fileToUpload, transferId, activeChat.id, (done, total) => {
                        const percent = Math.floor(done / total * 45);
                        if (percent === lastEncryptionProgress) return;
                        lastEncryptionProgress = percent;
                        setUploadProgress({ fileName: fileToUpload.name, stage: 'End-to-end encrypting…', percent, originalSize, compressedSize: fileToUpload.size });
                    })
                    : await encryptMediaForRecipients(recipientPublicKeys, fileToUpload);
                setUploadProgress({ fileName: fileToUpload.name, stage: 'Connecting directly to the other person…', percent: largeSnap ? 45 : 10, originalSize, compressedSize: fileToUpload.size });
                await sendSnapVideoDirect({
                    socket, chatId: activeChat.id, toUserId: recipient.id, transferId,
                    ciphertext: encryptedMedia.ciphertext, descriptor: encryptedMedia.descriptor,
                    file: fileToUpload,
                    onProgress: percent => setUploadProgress({ fileName: fileToUpload.name, stage: 'Sending directly to the other person…', percent: largeSnap ? 45 + Math.floor(percent * 0.55) : percent, originalSize, compressedSize: fileToUpload.size }),
                });
                const descriptor = JSON.stringify({ ...encryptedMedia.descriptor, url: `p2p://${transferId}` });
                setUploadProgress(null);
                const messageSent = await handleSendMessage(descriptor, preferredType || 'video', replyTo, disappearingTtl, null, true);
                if (!messageSent) throw new Error('The video was transferred directly, but the chat message could not be saved. Please retry sending it.');
                return { url: `p2p://${transferId}`, type: preferredType || 'video' };
            }
            const encryptedMedia = await encryptMediaForRecipients(recipientPublicKeys, fileToUpload);
            formData.append('file', encryptedMedia.ciphertext, 'attachment.e2ee');
            formData.append('encrypted', '1');
            formData.append('mediaKind', category === 'file' ? 'document' : category);
            const res = await axios.post('/api/upload', formData, {
                headers: {
                    'Content-Type': 'multipart/form-data',
                    Authorization: `Bearer ${token}`
                },
                timeout: 3600000,
                onUploadProgress: (progressEvent) => {
                    const pct = progressEvent.total ? Math.round((progressEvent.loaded / progressEvent.total) * 100) : 50;
                    const uploadStart = category === 'image' ? 30 : category === 'video' ? 55 : 5;
                    const mapped = uploadStart + Math.round(pct * (95 - uploadStart) / 100);
                    setUploadProgress(prev => ({
                        ...prev,
                        stage: `Uploading... ${pct}%`,
                        percent: mapped,
                        compressedSize: prev?.compressedSize ?? fileToUpload.size
                    }));
                }
            });

            const url = res.data.url;
            let type = preferredType || 'file';
            const isImage = file.type.startsWith('image/') || url.match(/\.(jpg|jpeg|png|gif|webp)$/i);
            const isAudio = file.type.startsWith('audio/') || file.name.startsWith('voice-') || url.match(/\.(mp3|wav|m4a|aac|oga)$/i);
            const isVideo = !isAudio && (file.type.startsWith('video/') || url.match(/\.(mp4|webm|ogg|mov)$/i));

            if (!preferredType) {
                if (isImage) type = 'image';
                else if (isAudio) type = 'audio';
                else if (isVideo) type = file.name.startsWith('video-note-') ? 'video_note' : 'video';
            }

            setUploadProgress(null);
            const descriptor = JSON.stringify({ ...encryptedMedia.descriptor, url });
            handleSendMessage(descriptor, type, replyTo, disappearingTtl, res.data.assetId);
            return { url, type };
        } catch (err) {
            setUploadProgress(null);
            console.error(err);
            const status = err.response?.status;
            const msg = status === 503
                ? 'Media safety service is temporarily unavailable. Your original is safe in Gallery—please retry shortly.'
                : status === 502
                    ? 'Upload server restarted or timed out. Please retry; the app will reuse an optimized upload copy.'
                    : err.response?.data?.error || err.response?.statusText || err.message;
            alert('Upload failed: ' + msg);
        }
    };

    const handleMessagePhotoSticker = async (photoMessage) => {
        const sourceUrl = String(photoMessage?.content || '');
        if (!sourceUrl) return;
        try {
            setUploadProgress({ fileName: 'Photo sticker', stage: 'Converting picture to sticker…', percent: 10, originalSize: null, compressedSize: null });
            const stickerFile = await photoUrlToStickerFile(sourceUrl);
            const uploaded = await handleUpload(stickerFile, 'sticker');
            if (uploaded?.url) localStorage.setItem('last_photo_sticker', uploaded.url);
        } catch (error) {
            setUploadProgress(null);
            alert(error.message || 'Could not make a sticker from this picture.');
        }
    };

    const handlePlaceSticker = async (message) => {
        const stickerUrl = localStorage.getItem('last_photo_sticker');
        if (!stickerUrl) return alert('Create a sticker from a chat photo first.');
        try {
            const res = await axios.post(`/api/messages/${message.id}/react`, { stickerUrl }, { headers: { Authorization: `Bearer ${token}` } });
            setMessages(items => items.map(item => String(item.id) === String(message.id) ? { ...item, reactions: res.data.reactions } : item));
        } catch (error) { alert(error.response?.data?.error || 'Could not place sticker'); }
    };

    const handleSearchUser = async (e) => {
        e.preventDefault();
        setSearchError('');
        setSearchedUser(null);
        const query = searchQuery.trim();
        const isHandleSearch = query.startsWith('@');
        const phoneDigits = query.replace(/\D/g, '');
        const compactQuery = query.replace(/[\s()+-]/g, '');
        const isPhoneSearch = !isHandleSearch && /^\d+$/.test(compactQuery) &&
            (phoneDigits.length === 10 || (phoneDigits.length === 12 && phoneDigits.startsWith('91')));

        if (!query) { setSearchError('Enter a phone number, numeric ID, or @handle'); return; }

        const searchPayload = isPhoneSearch ? phoneDigits.slice(-10) : query;
        try {
            const res = await axios.post('/api/user/search', { query: searchPayload }, { headers: { Authorization: `Bearer ${token}` } });
            if (res.data.error) setSearchError(res.data.error);
            else setSearchedUser(res.data);
        } catch (err) { setSearchError(err.response?.data?.error || "User not found"); }
    };

    const openNewChat = () => {
        setShowNotifications(false);
        nav.setShowSettings(false);
        if (!user?.hasPhone && !user?.phone) {
            setLinkPhoneError('');
            setShowLinkPhoneModal(true);
            return;
        }
        setShowSearchModal(true);
    };

    const [openComposerRequest, setOpenComposerRequest] = useState(0);
    const openContentPublisher = () => {
        setShowNotifications(false);
        setShowSearchModal(false);
        nav.navigateToView('social');
        setOpenComposerRequest(value => value + 1);
    };

    const closeActiveChat = () => {
        setActiveChat(null);
        localStorage.removeItem('activeChatId');
        if (routeChatId || pathname.startsWith('/chats/') || pathname.startsWith('/direct/t/')) navigate('/chats');
    };

    const openUserProfile = (userId) => {
        setShowShoppingMarketplace(false);
        setShowNotifications(false);
        setShowSearchModal(false);
        setActiveChat(null);
        localStorage.removeItem('activeChatId');
        nav.navigateToProfile(userId);
    };

    const openChats = () => {
        if (chatAreaLockEnabled && !chatAreaUnlocked) {
            setPendingProtectedChat(null);
            setPrivacyUnlockRequest({ type: 'area' });
            setPrivacyPin(''); setPrivacyPinError('');
            return;
        }
        setShowShoppingMarketplace(false);
        setShowNotifications(false);
        setShowSearchModal(false);
        nav.navigateToView('chats');
        nav.setMobileHomeTab('chats');
        setActiveChat(null);
        localStorage.removeItem('activeChatId');
    };

    const submitPrivacyUnlock = async event => {
        event.preventDefault();
        if (!await verifyDevicePin(privacyPin)) {
            setPrivacyPinError('Incorrect PIN. Try again.');
            setPrivacyPin('');
            return;
        }
        const request = privacyUnlockRequest;
        const targetChat = pendingProtectedChat;
        setPrivacyPin('');
        setPrivacyPinError('');
        setPrivacyUnlockRequest(null);
        setPendingProtectedChat(null);
        if (request?.type === 'chat' && targetChat) {
            setUnlockedChatIds(ids => [...new Set([...ids, String(targetChat.id)])]);
            openChatUnlocked(targetChat);
            return;
        }
        if (request?.type === 'area') setChatAreaUnlocked(true);
        if (targetChat && lockedChatIds.includes(String(targetChat.id)) && !unlockedChatIds.includes(String(targetChat.id))) {
            setPrivacyUnlockRequest({ type: 'chat' });
            setPendingProtectedChat(targetChat);
            return;
        }
        if (targetChat) {
            setUnlockedChatIds(ids => [...new Set([...ids, String(targetChat.id)])]);
            openChatUnlocked(targetChat);
            return;
        }
        nav.navigateToView('chats');
        setActiveChat(null);
    };

    const cancelPrivacyUnlock = () => {
        setPrivacyUnlockRequest(null);
        setPendingProtectedChat(null);
        setPrivacyPin('');
        setPrivacyPinError('');
        setActiveChat(null);
        localStorage.removeItem('activeChatId');
        nav.navigateToView('social');
    };

    const openTopBarFeature = (feature) => {
        setShowNotifications(false);
        setShowSearchModal(false);
        nav.hideAppNavForFeature();
        nav.navigateToView(feature);
        setActiveChat(null);
        localStorage.removeItem('activeChatId');
    };

    const handleAccountMenuAction = (action, draftText = '') => {
        setShowNotifications(false);
        setShowSearchModal(false);
        if (action === 'profile') {
            openUserProfile(user?.id);
            return;
        }
        if (action === 'drafts') {
            nav.setShowSettings(false);
            nav.setShowReels(false); nav.setShowPodlive(false); nav.setShowAiChat(false); nav.setShowSmartSpace(false); nav.setShowSaskatAI(false);
            nav.setShowSocial(true);
            setOpenComposerRequest(value => value + 1);
            return;
        }
        if (action === 'draft') {
            openContentPublisher();
            window.setTimeout(() => window.dispatchEvent(new CustomEvent('ducor-open-social-draft', { detail: { text: draftText } })), 120);
            return;
        }
        const targetScreen = action === 'avatar' ? 'profile' : action === 'premium' || action === 'earn' ? 'premium' : action === 'display' ? 'chats' : 'settings';
        setSettingsInitialScreen(targetScreen);
        nav.setShowSettings(true);
    };

    const handleDucorAgentCommand = async (spokenCommand) => {
        const command = String(spokenCommand || '').toLowerCase().replace(/[.,!?]/g, ' ').replace(/\s+/g, ' ').trim();
        const clearCurrentView = () => {
            setShowNotifications(false);
            setShowSearchModal(false);
            nav.setShowSettings(false);
            nav.setShowReels(false);
            nav.setShowPodlive(false);
            nav.setShowSocial(false);
            nav.setShowAiChat(false);
            nav.setShowSmartSpace(false);
            setActiveChat(null);
            localStorage.removeItem('activeChatId');
        };

        if (/^(close|close agent|stop|band karo|agent band karo|ducor band karo|saskat band karo)$/.test(command)) {
            nav.setShowSaskatAI(false);
            return 'Ducor band ho raha hai.';
        }
        if (/\b(reels?|short videos?)\b/.test(command) || command.includes('रील')) {
            clearCurrentView(); nav.setShowReels(true); nav.setMobileHomeTab('chats');
            return 'Reels khol diye.';
        }
        if (/\b(pod ?live|live audio|podcast)\b/.test(command) || command.includes('पॉडलाइव')) {
            clearCurrentView(); nav.setShowPodlive(true);
            return 'PodLive khol diya.';
        }
        const chatWithMatch = command.match(/^(?:open|start|kholo|khol) chat with (.+)$/);
        if (chatWithMatch) {
            try {
                const response = await axios.post('/api/user/search', { query: chatWithMatch[1].trim() }, {
                    headers: { Authorization: `Bearer ${token}` },
                });
                const targetUser = response.data?.user || response.data;
                if (!targetUser?.id) return response.data?.error || 'Us naam se user nahi mila.';
                await startChat(targetUser);
                return `${targetUser.username || chatWithMatch[1]} ke saath chat khol di.`;
            } catch (error) {
                return error.response?.data?.error || 'User search nahi ho saki.';
            }
        }
        if (/\b(new chat|start chat|find a person|naya chat)\b/.test(command) || command.includes('नया चैट')) {
            openNewChat();
            return 'New chat search khol diya.';
        }
        if (/\b(chats?|messages?|inbox)\b/.test(command) || command.includes('चैट')) {
            clearCurrentView(); nav.setMobileHomeTab('chats');
            return 'Chats khol diye.';
        }
        if (/\b(social|feed|home|posts?)\b/.test(command) || command.includes('पोस्ट') || command.includes('सोशल')) {
            clearCurrentView(); nav.setShowSocial(true);
            return 'Social feed khol diya.';
        }
        if (/\b(publish|create post|write a post|new post|post likho)\b/.test(command)) {
            clearCurrentView(); nav.setShowSocial(true); setOpenComposerRequest(value => value + 1);
            return 'Publish composer khol diya. Post publish karne se pehle aap review karke khud confirm karein.';
        }
        if (/\b(notification|notifications|notis|सूचना)\b/.test(command)) {
            clearCurrentView(); setShowNotifications(true);
            return 'Notifications khol diye.';
        }
        if (/\b(search|find|khojo|dhundo)\b/.test(command) || command.includes('ढूंढ')) {
            const query = command.replace(/^(search|find|khojo|dhundo|ढूंढ)( karo)?\s*/, '').trim();
            setSearchQuery(query);
            setShowSearchModal(true);
            return query ? `${query} ke liye search khol diya.` : 'Search khol diya. Ab app mein search kar sakte hain.';
        }
        if (/\b(edit avatar|change avatar|profile photo|avatar badlo)\b/.test(command)) {
            setSettingsInitialScreen('profile'); nav.setShowSettings(true);
            return 'Profile settings khol diye. Avatar controls wahan milenge.';
        }
        if (/\b(profile|my profile|view profile|meri profile)\b/.test(command) || command.includes('प्रोफाइल')) {
            openUserProfile(user?.id);
            return 'Aapki profile khol di.';
        }
        if (/\b(drafts?|draft dikhao)\b/.test(command)) {
            window.dispatchEvent(new CustomEvent('ducor-open-drafts'));
            return 'Aapke saved drafts khol diye.';
        }
        if (/\b(earn|earnings|earning|kamai)\b/.test(command)) {
            handleAccountMenuAction('earn');
            return 'Creator earning options khol diye.';
        }
        if (/\b(premium|upgrade)\b/.test(command)) {
            setSettingsInitialScreen('premium'); nav.setShowSettings(true);
            return 'Premium settings khol diye.';
        }
        if (/\b(display mode|theme|dark mode|light mode|display)\b/.test(command)) {
            setSettingsInitialScreen('chats'); nav.setShowSettings(true);
            return 'Display settings khol diye.';
        }
        if (/\b(settings|app settings|setting)\b/.test(command) || command.includes('सेटिंग')) {
            setSettingsInitialScreen('settings'); nav.setShowSettings(true);
            return 'App settings khol di.';
        }

        return 'Ye voice command abhi supported nahi hai. Aap Chats, Social, Reels, PodLive, Publish, Search, Profile, Notifications ya Settings bol sakte hain.';
    };

    const handleLinkPhone = async (event) => {
        event.preventDefault();
        if (linkPhone.length !== 10) { setLinkPhoneError('Phone number must be exactly 10 digits'); return; }
        setLinkingPhone(true);
        setLinkPhoneError('');
        try {
            const response = await axios.post('/api/user/link-phone', { phone: linkPhone }, { headers: { Authorization: `Bearer ${token}` } });
            updateUser(response.data.user);
            setShowLinkPhoneModal(false);
            setLinkPhone('');
            setShowSearchModal(true);
        } catch (error) {
            setLinkPhoneError(error.response?.data?.error || 'Could not link this number');
        } finally {
            setLinkingPhone(false);
        }
    };

    const handleDeleteChat = (chatId) => { setChatToDelete(chatId); };
    const handleDeleteChatConfirm = async (chatId, option) => {
        try {
            await axios.delete(`/api/chats/${chatId}?option=${option}`, { headers: { Authorization: `Bearer ${token}` } });
            setChats(prev => prev.filter(c => c.id !== chatId));
            if (activeChat?.id === chatId) { setActiveChat(null); localStorage.removeItem('activeChatId'); }
        } catch (err) { console.error(err); } finally { setChatToDelete(null); }
    };

    const handleDeleteSelectedChats = async (chatIds) => {
        if (!chatIds?.length || !window.confirm(`Delete ${chatIds.length} selected chat${chatIds.length === 1 ? '' : 's'} for you?`)) return;
        const results = await Promise.allSettled(chatIds.map(chatId => axios.delete(`/api/chats/${chatId}?option=me`, { headers: { Authorization: `Bearer ${token}` } })));
        const deleted = new Set(chatIds.filter((_, index) => results[index].status === 'fulfilled'));
        setChats(previous => previous.filter(chat => !deleted.has(chat.id)));
        if (activeChat && deleted.has(activeChat.id)) { setActiveChat(null); localStorage.removeItem('activeChatId'); }
        if (deleted.size !== chatIds.length) window.alert(`${deleted.size} chats deleted. Some chats could not be deleted; try those again.`);
    };

    const handleDeleteMessage = (message) => { setMsgToDelete(message); };
    const handleDeleteMessageConfirm = async (messageId, option) => {
        try {
            const res = await axios.delete(`/api/messages/${messageId}?option=${option}`, { headers: { Authorization: `Bearer ${token}` } });
            if (option === 'everyone') {
                setMessages(prev => prev.map(m => m.id === messageId ? { ...m, content: '', type: 'deleted', deletedAt: res.data.deletedAt } : m));
            } else {
                setMessages(prev => prev.filter(m => m.id !== messageId));
            }
        } catch (err) { console.error(err); } finally { setMsgToDelete(null); }
    };

    const handleBlockUser = async (targetUserId) => {
        try {
            await axios.post('/api/user/block', { userId: targetUserId }, { headers: { Authorization: `Bearer ${token}` } });
            setBlockedUsers(prev => [...prev, targetUserId]);
        } catch (err) { console.error(err); }
    };

    const handleUnblockUser = async (targetUserId) => {
        try {
            await axios.post('/api/user/unblock', { userId: targetUserId }, { headers: { Authorization: `Bearer ${token}` } });
            setBlockedUsers(prev => prev.filter(id => id !== targetUserId));
        } catch (err) { console.error(err); }
    };

    const handleDeleteAvatar = async () => {
        try {
            const res = await axios.delete('/api/user/avatar', { headers: { Authorization: `Bearer ${token}` } });
            updateUser(res.data.user);
            await fetchChats();
        } catch (err) { console.error(err); }
    };

    const handleCopyMessage = async (message) => {
        try { await navigator.clipboard.writeText(message.content || ''); } catch { alert('Could not copy message'); }
    };

    const openEditMessage = (message) => {
        setEditingMessage(message);
        setEditText(message.content || '');
    };

    const submitEditMessage = async (e) => {
        e.preventDefault();
        if (!editingMessage || !editText.trim()) return;
        try {
            const encryptedContent = await encryptForRecipients(
                Object.fromEntries(activeChat.participants.map(p => [p.id, sameUserId(p.id, user.id) ? publicKey : p.publicKey])),
                editText.trim()
            );
            const res = await axios.put(`/api/messages/${editingMessage.id}`, { content: encryptedContent }, {
                headers: { Authorization: `Bearer ${token}` }
            });
            setMessages(prev => prev.map(m => m.id === editingMessage.id ? { ...m, content: editText.trim(), editedAt: res.data.editedAt } : m));
            setEditingMessage(null);
            setEditText('');
        } catch (err) { console.error(err); alert('Could not edit message'); }
    };

    const handleReactMessage = async (message, emoji) => {
        try {
            const res = await axios.post(`/api/messages/${message.id}/react`, { emoji }, { headers: { Authorization: `Bearer ${token}` } });
            setMessages(prev => prev.map(m => String(m.id) === String(message.id) ? { ...m, reactions: res.data.reactions } : m));
        } catch (err) { console.error(err); }
    };

    const handlePinMessage = async (message) => {
        try {
            const res = await axios.post(`/api/messages/${message.id}/pin`, {}, { headers: { Authorization: `Bearer ${token}` } });
            setMessages(prev => prev.map(m => m.id === message.id ? { ...m, isPinned: res.data.isPinned } : m));
        } catch (err) { console.error(err); }
    };

    const handleForwardToChat = async (targetChat) => {
        if (!forwardMessage) return;
        const clientMessageId = `forward_${Date.now()}_${crypto.randomUUID?.() || Math.random().toString(36).slice(2)}`;
        let encryptedContent = null;
        try {
            const recipientPublicKeys = {};
            for (const participant of targetChat.participants) {
                const isCurrentUser = sameUserId(participant.id, user.id);
                const participantPublicKey = isCurrentUser ? publicKey : participant.publicKey;
                if (!participantPublicKey) return alert(`${participant.username} does not have an encryption key yet.`);
                if (!isCurrentUser) await assertPinnedPublicKey(participant.id, participantPublicKey);
                recipientPublicKeys[participant.id] = participantPublicKey;
            }
            encryptedContent = await encryptForRecipients(recipientPublicKeys, forwardMessage.content);
            if (!navigator.onLine || !socket?.connected) {
                enqueueOfflineMessage(user.id, targetChat.id, encryptedContent, forwardMessage.type || 'text', null, 0, clientMessageId);
                setForwardMessage(null);
                alert('Network unavailable. The share is queued and will send when you reconnect.');
                return;
            }
            await emitWithAcknowledgement(socket, 'send_message', {
                chatId: targetChat.id, clientMessageId, content: encryptedContent,
                type: forwardMessage.type || 'text', ttl: 0, replyToId: null,
                replyContent: null, replySenderName: null
            });
            setForwardMessage(null);
        } catch (err) {
            console.error(err);
            if (err.code === 'CONTACT_KEY_CHANGED') {
                setShowEncryptionInfo(true);
                return;
            }
            if (err.retryable !== false && encryptedContent) {
                enqueueOfflineMessage(user.id, targetChat.id, encryptedContent, forwardMessage.type || 'text', null, 0, clientMessageId);
                setForwardMessage(null);
                alert('Network unavailable. The share is queued and will send when you reconnect.');
            } else {
                alert(err.message || 'Could not forward message');
            }
        }
    };

    const shareReelToChat = (reel) => {
        const reelUrl = `${window.location.origin}/reels/${reel.id}`;
        const caption = String(reel.caption || '').trim();
        nav.setShowReels(false);
        setForwardMessage({
            content: `${caption ? `${caption}\n` : ''}${reelUrl}`,
            type: 'text',
            _shareSource: 'reel',
        });
    };

    const shareSocialPostToChat = (post) => {
        const displayPost = post.isRetweet && post.originalPost ? post.originalPost : post;
        const postUrl = `${window.location.origin}/posts/${encodeURIComponent(post.id)}`;
        const caption = String(displayPost.caption || '').trim();
        nav.setShowSocial(false);
        setForwardMessage({
            content: `${caption ? `${caption}\n` : ''}${postUrl}`,
            type: 'text',
            _shareSource: 'social',
        });
    };

    const openSocialDirectMessage = async (socialUser) => {
        if (!socialUser?.id || String(socialUser.id) === String(user?.id)) return;
        try {
            const existing = chats.find(chat => !chat.isGroup && chat.participants?.length === 2
                && chat.participants.some(participant => sameUserId(participant.id, user.id))
                && chat.participants.some(participant => sameUserId(participant.id, socialUser.id)));
            let chatId = existing?.id;
            if (!chatId) {
                // Profile messaging must work for social discovery users too;
                // requiring a phone/contact search first made this action fail.
                const connected = await axios.post(`/api/users/${encodeURIComponent(socialUser.id)}/connect`, {}, {
                    headers: { Authorization: `Bearer ${token}` },
                });
                chatId = connected.data.chatId;
            }
            const updatedChats = await fetchChats();
            const target = updatedChats.find(chat => String(chat.id) === String(chatId)) || existing || {
                id: chatId,
                isGroup: false,
                name: socialUser.username || 'Chat',
                avatar: socialUser.avatar || '',
                participants: [user, socialUser],
                unreadCount: 0,
                lastMessage: { content: 'No messages', timestamp: null, type: 'text' },
            };
            navigateToChat(target);
            nav.setShowSocial(false);
        } catch (error) { alert(error.response?.data?.error || error.message || 'Could not start direct message'); }
    };

    const handleTyping = (isTyping) => {
        if (!socket || !visibleActiveChat) return;
        socket.emit('typing', { chatId: visibleActiveChat.id, isTyping });
        if (!isTyping && liveNoteEnabled) {
            window.clearTimeout(liveNoteTimerRef.current);
            liveNoteSequenceRef.current += 1;
            socket.emit('live_note_end', { chatId: visibleActiveChat.id });
        }
    };

    const openActiveChatInfo = async () => {
        setShowInfoPanel(true);
        setContactBusinessInfo(null);
        if (!visibleActiveChat?.isGroup) {
            const other = getOtherParticipant(visibleActiveChat);
            if (other?.id) {
                try {
                    const res = await axios.get(`/api/business/${other.id}`, { headers: { Authorization: `Bearer ${token}` } });
                    setContactBusinessInfo(res.data);
                } catch (err) {
                    if (err.response?.status !== 404) console.warn('Business profile unavailable', err);
                }
            }
        }
    };

    const sendLiveLocationMessage = useCallback(payload => {
        handleSendMessage(JSON.stringify(payload), 'live_location');
    }, [handleSendMessage]);

    const reportLiveLocationError = useCallback(error => {
        console.error('Live location error', error);
        alert('Live location needs precise location permission.');
    }, []);

    const { liveLocationSharing, timeLeft, startLiveLocation, stopLiveLocation } = useLiveLocationSharing({
        socket, sendLocationMessage: sendLiveLocationMessage, onError: reportLiveLocationError,
    });

    const handleTranslate = useCallback(async (text, targetLang, sourceLang = 'auto') => {
        if (!token) return '';
        try {
            const res = await axios.post('/api/translate', { text, target_lang: targetLang, source_lang: sourceLang }, {
                headers: { Authorization: `Bearer ${token}` }
            });
            return res.data.translatedText;
        } catch (err) { console.error("Translation error", err); throw err; }
    }, [token]);

    const formatTimeLeft = (seconds) => {
        if (!seconds) return "";
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };

    const startChat = async (targetUser = searchedUser) => {
        if (!targetUser || !user || !token) return null;
        if (!targetUser.id || String(targetUser.id) === String(user.id)) {
            setSearchError(String(targetUser.id) === String(user.id)
                ? 'You cannot start a chat with yourself'
                : 'Search for a valid user before starting a chat');
            return null;
        }
        const existingChat = chats.find(chat =>
            !chat.isGroup && chat.participants?.length === 2
            && chat.participants.some(participant => sameUserId(participant.id, user.id))
            && chat.participants.some(participant => sameUserId(participant.id, targetUser.id))
        );
        if (existingChat) {
            navigateToChat(existingChat);
            setShowSearchModal(false);
            setSearchQuery('');
            setSearchedUser(null);
            return existingChat;
        }
        try {
            const res = await axios.post('/api/chats/create', { participants: [user.id, targetUser.id], isGroup: false }, {
                headers: { Authorization: `Bearer ${token}` }
            });
            const updatedChats = await fetchChats();
            const newChat = updatedChats.find(chat => String(chat.id) === String(res.data.id)) || {
                id: res.data.id,
                isGroup: false,
                name: targetUser.username || targetUser.name || 'Chat',
                avatar: targetUser.avatar || '',
                participants: [user, targetUser],
                unreadCount: 0,
                lastMessage: { content: 'No messages', timestamp: null, type: 'text' },
            };
            navigateToChat(newChat);
            setShowSearchModal(false);
            setSearchQuery('');
            setSearchedUser(null);
            return newChat;
        } catch (err) {
            console.error(err);
            setSearchError(err.response?.data?.error || "Could not start chat");
            return null;
        }
    };

    const startShopChat = async (seller) => {
        if (!seller?.id || !token) return null;
        try {
            const response = await axios.post('/api/business/shop-chat', { businessUserId: seller.id }, {
                headers: { Authorization: `Bearer ${token}` },
            });
            const updatedChats = await fetchChats();
            const shopChat = updatedChats.find(chat => String(chat.id) === String(response.data.id));
            if (shopChat) navigateToChat(shopChat);
            return shopChat || null;
        } catch (err) {
            setSearchError(err.response?.data?.error || 'Could not open a chat with this seller.');
            return null;
        }
    };

    const openShoppingMarketplace = () => {
        setShowNotifications(false);
        setShowSearchModal(false);
        nav.setShowSettings(false);
        nav.setShowSocial(false);
        nav.setShowReels(false);
        nav.setShowPodlive(false);
        nav.setShowAiChat(false);
        nav.setShowSmartSpace(false);
        nav.setShowSaskatAI(false);
        setActiveChat(null);
        localStorage.removeItem('activeChatId');
        navigate('/shopping');
    };

    const openShopBusinessTools = () => {
        setShowShoppingMarketplace(false);
        setSettingsInitialScreen('settings');
        nav.setShowSettings(true);
    };

    const shareMarketplaceProduct = ({ destination, text, affiliateCode }) => {
        if (destination === 'chat') {
            if (!activeChat?.id) return false;
            setShowShoppingMarketplace(false);
            window.setTimeout(() => window.dispatchEvent(new CustomEvent('ducor-prefill-chat-message', { detail: { chatId: activeChat.id, text } })), 100);
            return true;
        }
        setShowShoppingMarketplace(false);
        nav.setShowSettings(false); nav.setShowSocial(false); nav.setShowReels(false);
        nav.setShowPodlive(false); nav.setShowAiChat(false); nav.setShowSmartSpace(false); nav.setShowSaskatAI(false);
        setActiveChat(null); localStorage.removeItem('activeChatId');
        if (destination === 'social') {
            nav.setShowSocial(true);
            window.setTimeout(() => window.dispatchEvent(new CustomEvent('ducor-open-social-draft', { detail: { text, affiliateCode } })), 250);
        } else {
            nav.setShowReels(true);
            window.setTimeout(() => window.dispatchEvent(new CustomEvent('ducor-open-reel-product-draft', { detail: { text, affiliateCode } })), 250);
        }
        return true;
    };

    const handleGlobalSearchResult = (type, item) => {
        if (type === 'chat') {
            nav.setShowSocial(false);
            nav.setShowReels(false);
            nav.setShowPodlive(false);
            nav.setShowAiChat(false);
            nav.setShowSmartSpace(false);
            navigateToChat(item);
            return;
        }
        if (type === 'profile') {
            openUserProfile(item.id);
            return;
        }
        if (type === 'reel') {
            setGlobalSearchReel(item);
            nav.setShowSocial(false);
            nav.setShowPodlive(false);
            nav.setShowAiChat(false);
            nav.setShowSmartSpace(false);
            nav.setShowSaskatAI(false);
            nav.setShowReels(true);
            return;
        }
        if (type === 'post') {
            nav.setShowReels(false);
            nav.setShowPodlive(false);
            nav.setShowAiChat(false);
            nav.setShowSmartSpace(false);
            nav.setShowSaskatAI(false);
            nav.setShowSocial(true);
            nav.setSocialDeepLink({ type: 'post', id: item.id });
            return;
        }
        if (type === 'community' && item.type === 'channel') {
            nav.setShowReels(false);
            nav.setShowPodlive(false);
            nav.setShowAiChat(false);
            nav.setShowSmartSpace(false);
            nav.setShowSaskatAI(false);
            nav.setShowSocial(true);
            nav.setSocialDeepLink({ type: 'channel', id: item.id });
            return;
        }
        if (type === 'community') {
            groups.setSearchModalTab('discover_groups');
            groups.setGroupSearchQuery(item.name);
            setShowSearchModal(true);
        }
    };

    const handleAvatarChange = (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        if (!file.type.startsWith('image/')) return alert('Please select an image file.');
        const reader = new FileReader();
        reader.onload = () => setPendingCropImg({ type: 'avatar', src: reader.result });
        reader.readAsDataURL(file);
    };

    const handleContactDpChange = (event, contactId) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file || !contactId) return;
        if (!file.type.startsWith('image/')) return alert('Please select an image file.');
        const reader = new FileReader();
        reader.onload = () => setPendingCropImg({ type: 'contact-dp', src: reader.result, contactId });
        reader.readAsDataURL(file);
    };

    const uploadCroppedImage = async (file) => {
        if (!pendingCropImg) return;
        const formData = new FormData();
        formData.append('avatar', file);

        if (pendingCropImg.type === 'avatar') {
            try {
                const res = await axios.post('/api/user/avatar', formData, {
                    headers: { 'Content-Type': 'multipart/form-data', Authorization: `Bearer ${token}` }
                });
                updateUser(res.data.user);
                await fetchChats();
            } catch (err) {
                console.error(err);
                alert(err.response?.data?.error || "Could not update profile photo");
            }
        } else if (pendingCropImg.type === 'contact-dp') {
            try {
                const res = await axios.post(`/api/user/contact-avatar/${pendingCropImg.contactId}`, formData, {
                    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'multipart/form-data' }
                });
                setChats(prev => prev.map(chat => chat.id === activeChatRef.current?.id
                    ? { ...chat, myAvatarForContact: res.data.avatar, hasCustomAvatarForContact: true } : chat));
                setActiveChat(prev => prev ? { ...prev, myAvatarForContact: res.data.avatar, hasCustomAvatarForContact: true } : prev);
            } catch (err) { alert(err.response?.data?.error || 'Could not set contact-specific DP.'); }
        }
        setPendingCropImg(null);
    };

    const resetContactDp = async (contactId) => {
        if (!contactId) return;
        try {
            const res = await axios.delete(`/api/user/contact-avatar/${contactId}`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            setChats(prev => prev.map(chat => chat.id === activeChatRef.current?.id
                ? { ...chat, myAvatarForContact: res.data.avatar || user?.avatar, hasCustomAvatarForContact: false } : chat));
            setActiveChat(prev => prev ? { ...prev, myAvatarForContact: res.data.avatar || user?.avatar, hasCustomAvatarForContact: false } : prev);
        } catch (err) { alert(err.response?.data?.error || 'Could not restore default DP.'); }
    };

    const getOtherParticipant = (chat) => {
        if (!chat || chat.isGroup) return null;
        if (!Array.isArray(chat.participants)) return null;
        return chat.participants.find(participant => participant?.id && String(participant.id) !== String(user?.id)) || null;
    };

    const formatLastSeen = (lastSeen) => {
        if (!lastSeen) return "last seen recently";
        const date = new Date(lastSeen);
        const today = new Date();
        const isToday = date.toDateString() === today.toDateString();
        if (isToday) return `last seen today at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        return `last seen ${date.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    };

    const openNotifications = () => {
        setShowNotifications(prev => !prev);
        setShowSearchModal(false);
        nav.setShowSettings(false);
        setUnreadCount(0);
        handleMarkAllRead();
    };

    // Navigation items
    const navItems = [
        { label: 'Reels', icon: PlayIcon, active: nav.showReels, action: () => { nav.hideAppNavForFeature(); nav.navigateToView('reels'); } },
        { label: 'Social', icon: PhotoIcon, active: nav.showSocial, action: () => { nav.hideAppNavForFeature(); nav.navigateToView('social'); } },
        { label: 'PodLive', icon: MicrophoneIcon, active: nav.showPodlive, action: () => { nav.hideAppNavForFeature(); nav.navigateToView('podlive'); }, badge: nav.podliveLiveCount || 0 },
        { label: 'Notify', icon: BellIcon, active: showNotifications, action: openNotifications, badge: unreadCount },
        { label: 'Publish', icon: PlusIcon, active: false, action: openContentPublisher },
        { label: chatAreaLockEnabled ? 'Chats 🔒' : 'Chats', icon: ChatBubbleLeftRightIcon, active: !showShoppingMarketplace && !nav.showSocial && !nav.showReels && !nav.showPodlive && !nav.showAiChat && !nav.showSmartSpace && !nav.showSaskatAI && !nav.showSettings, action: openChats },
        { label: 'Shopping', icon: ShoppingBagIcon, active: showShoppingMarketplace, action: openShoppingMarketplace },
        { label: 'Settings', icon: Cog6ToothIcon, active: nav.showSettings, action: () => { setShowNotifications(false); setShowSearchModal(false); nav.navigateToView('settings'); } }
    ];

    const featureOverlayOpen = showSearchModal || showLinkPhoneModal || showNotifications || nav.showSettings || nav.showSaskatAI || calls.showCallModal || calls.incomingCall || showShoppingMarketplace;
    const appNavHidden = featureOverlayOpen || Boolean(activeChat);
    const activeChatWallpaperPref = visibleActiveChat ? chatWallpaperPrefs[String(visibleActiveChat.id)] : null;
    const activeChatWallpaper = activeChatWallpaperPref?.type === 'preset' ? activeChatWallpaperPref.value : prefs.wallpaper;
    const customWallpaper = activeChatWallpaperPref?.type === 'image'
        ? activeChatWallpaperPref.value
        : activeChatWallpaper === 'custom' ? localStorage.getItem('custom_chat_wallpaper') : null;
    const hasCustomWallpaper = Boolean(customWallpaper);
    const chatBackground = activeChatWallpaper === 'dots'
        ? 'radial-gradient(circle at 1px 1px, rgba(255,255,255,0.12) 1px, transparent 0), #0b141a'
        : activeChatWallpaper === 'emerald'
            ? 'linear-gradient(135deg, #06251f, #111b21 55%, #17212b)'
            : activeChatWallpaper === 'white'
                ? '#ffffff'
                : activeChatWallpaper === 'sunset' ? 'linear-gradient(145deg, #431407, #9a3412 48%, #701a75)'
                : activeChatWallpaper === 'ocean' ? 'linear-gradient(145deg, #082f49, #0e7490 48%, #164e63)'
                : activeChatWallpaper === 'lavender' ? 'linear-gradient(145deg, #312e81, #6d28d9 52%, #4c1d95)'
                : activeChatWallpaper === 'rose' ? 'linear-gradient(145deg, #4c0519, #9f1239 52%, #831843)'
                : activeChatWallpaper === 'sand' ? 'linear-gradient(145deg, #78350f, #a16207 52%, #713f12)'
                : activeChatWallpaper === 'aurora' ? 'linear-gradient(135deg, #042f2e, #065f46 34%, #312e81 68%, #4c1d95)'
                : 'linear-gradient(to bottom, #0b141a, #0d1b22)';

    useEffect(() => {
        if (!appNavHidden) nav.setNavPeekOpen(false);
    }, [appNavHidden]);

    useEffect(() => {
        localStorage.setItem('app_nav_collapsed', nav.navCollapsed ? '1' : '0');
    }, [nav.navCollapsed]);

    const unlockApp = async (event) => {
        event.preventDefault();
        if (await verifyDevicePin(unlockPin)) {
            setAppLocked(false); setUnlockPin(''); setUnlockError('');
        } else {
            setUnlockError('Incorrect PIN');
        }
    };

    return (
        <div className="reddit-app-shell flex h-[100dvh] flex-col bg-signal-bg overflow-hidden text-gray-100 font-sans relative">
            {pendingCropImg && (
                <ImageCropperModal
                    imageSrc={pendingCropImg.src}
                    onCropDone={uploadCroppedImage}
                    onCancel={() => setPendingCropImg(null)}
                />
            )}
            <AppTopBar
                user={user}
                token={token}
                chats={chatsVisibleToOtherFeatures}
                onMenu={() => nav.isMobile ? nav.setNavPeekOpen(value => !value) : nav.setNavCollapsed(value => !value)}
                onCreate={openContentPublisher}
                onNotifications={openNotifications}
                onProfile={handleAccountMenuAction}
                onChat={openChats}
                onReels={() => openTopBarFeature('reels')}
                onPodlive={() => openTopBarFeature('podlive')}
                onAgentCommand={handleDucorAgentCommand}
                onSelectSearchResult={handleGlobalSearchResult}
                onMessageUser={startChat}
                unreadCount={unreadCount}
            />
            <div className="reddit-app-body relative flex min-h-0 flex-1 overflow-hidden">
            <HomeModalsContainer
                snapNotice={snapNotice}
                setSnapNotice={setSnapNotice}
                chats={chatsVisibleToOtherFeatures}
                setActiveChat={navigateToChat}
                appLocked={appLocked}
                unlockError={unlockError}
                setUnlockPin={setUnlockPin}
                unlockApp={unlockApp}
                unlockPin={unlockPin}
                isOnline={isOnline}
                editingMessage={editingMessage}
                setEditingMessage={setEditingMessage}
                editText={editText}
                setEditText={setEditText}
                submitEditMessage={submitEditMessage}
                forwardMessage={forwardMessage}
                setForwardMessage={setForwardMessage}
                visibleActiveChat={visibleActiveChat}
                handleForwardToChat={handleForwardToChat}
                showLinkPhoneModal={showLinkPhoneModal}
                setShowLinkPhoneModal={setShowLinkPhoneModal}
                handleLinkPhone={handleLinkPhone}
                linkPhone={linkPhone}
                setLinkPhone={setLinkPhone}
                linkPhoneError={linkPhoneError}
                linkingPhone={linkingPhone}
                showSearchModal={showSearchModal}
                setShowSearchModal={setShowSearchModal}
                searchModalTab={groups.searchModalTab}
                setSearchModalTab={groups.setSearchModalTab}
                handleSearchUser={handleSearchUser}
                searchQuery={searchQuery}
                setSearchQuery={setSearchQuery}
                searchError={searchError}
                searchedUser={searchedUser}
                startChat={startChat}
                handleCreateGroup={groups.handleCreateGroup}
                newGroupName={groups.newGroupName}
                setNewGroupName={groups.setNewGroupName}
                newGroupIsPublic={groups.newGroupIsPublic}
                setNewGroupIsPublic={groups.setNewGroupIsPublic}
                handleSearchGroups={groups.handleSearchGroups}
                groupSearchQuery={groups.groupSearchQuery}
                setGroupSearchQuery={groups.setGroupSearchQuery}
                loadingGroups={groups.loadingGroups}
                discoveredGroups={groups.discoveredGroups}
                handleJoinGroup={groups.handleJoinGroup}
                editNicknameChat={prefs.editNicknameChat}
                setEditNicknameChat={prefs.setEditNicknameChat}
                nicknameInput={prefs.nicknameInput}
                setNicknameInput={prefs.setNicknameInput}
                saveNickname={prefs.saveNickname}
                uploadProgress={uploadProgress}
                topInfoMessage={topInfoMessage}
                setTopInfoMessage={setTopInfoMessage}
                msgToDelete={msgToDelete}
                setMsgToDelete={setMsgToDelete}
                handleDeleteMessageConfirm={handleDeleteMessageConfirm}
                chatToDelete={chatToDelete}
                setChatToDelete={setChatToDelete}
                handleDeleteChatConfirm={handleDeleteChatConfirm}
                showEncryptionInfo={showEncryptionInfo}
                setShowEncryptionInfo={setShowEncryptionInfo}
                user={user}
                publicKey={publicKey}
                appNavHidden={appNavHidden}
                isMobile={nav.isMobile}
                navPeekOpen={nav.navPeekOpen}
                setNavPeekOpen={nav.setNavPeekOpen}
            />

            {/* Left side navigation rail */}
            <HomeNavigationRail
                navPeekOpen={nav.navPeekOpen}
                setNavPeekOpen={nav.setNavPeekOpen}
                navItems={navItems}
                user={user}
                navCollapsed={nav.navCollapsed}
            />

            {/* Sidebar with Contacts and Status */}
            <ChatSidebar
                activeChat={activeChat}
                setActiveChat={navigateToChat}
                user={user}
                token={token}
                openNewChat={openNewChat}
                onOpenAiChat={() => nav.setShowAiChat(true)}
                avatarInputRef={avatarInputRef}
                handleAvatarChange={handleAvatarChange}
                handleDeleteAvatar={handleDeleteAvatar}
                sidebarSearchQuery={sidebarSearchQuery}
                setSidebarSearchQuery={setSidebarSearchQuery}
                handleStatusGroupsChange={handleStatusGroupsChange}
                storyUserIds={storyUserIds}
                isMobile={nav.isMobile}
                mobileHomeTab={nav.mobileHomeTab}
                setMobileHomeTab={nav.setMobileHomeTab}
                archivedChatsList={visibleArchivedChats}
                filteredChats={visibleFilteredChats}
                loadingChats={loadingChats}
                showArchive={prefs.showArchive}
                setShowArchive={prefs.setShowArchive}
                nicknames={prefs.nicknames}
                mutedChats={prefs.mutedChats}
                pinnedChats={prefs.pinnedChats}
                totalUnreadMessages={totalUnreadMessages}
                startCallForChat={calls.startCallForChat}
                onOpenShopping={openShoppingMarketplace}
                onDeleteSelectedChats={handleDeleteSelectedChats}
            />

            {/* Main Chat View */}
            <ChatWindowView
                visibleActiveChat={visibleActiveChat}
                activeChat={activeChat}
                setActiveChat={setActiveChat}
                onCloseChat={closeActiveChat}
                showChatDraw={showChatDraw}
                setShowChatDraw={setShowChatDraw}
                drawSource={drawSource}
                setDrawSource={setDrawSource}
                liveLocationSharing={liveLocationSharing}
                timeLeft={timeLeft}
                stopLiveLocation={stopLiveLocation}
                formatTimeLeft={formatTimeLeft}
                messages={messages}
                messagesContainerRef={messagesContainerRef}
                messagesEndRef={messagesEndRef}
                messageRefsMap={messageRefsMap}
                userScrolledUpRef={userScrolledUpRef}
                user={user}
                token={token}
                socket={socket}
                openActiveChatInfo={openActiveChatInfo}
                getChatDisplayName={prefs.getChatDisplayName}
                getOtherParticipant={getOtherParticipant}
                formatLastSeen={formatLastSeen}
                smartSpaceButtonEnabled={nav.smartSpaceButtonEnabled}
                setShowSmartSpace={nav.setShowSmartSpace}
                showMessageSearch={showMessageSearch}
                setShowMessageSearch={setShowMessageSearch}
                messageSearchQuery={messageSearchQuery}
                setMessageSearchQuery={setMessageSearchQuery}
                startCall={calls.startCall}
                showTopDropdown={showTopDropdown}
                setShowTopDropdown={setShowTopDropdown}
                aiEnabled={aiEnabled}
                setAiEnabled={setAiEnabled}
                setSmartSpaceButtonEnabled={nav.setSmartSpaceButtonEnabled}
                smartRepliesEnabled={smartRepliesEnabled}
                setSmartRepliesEnabled={setSmartRepliesEnabled}
                showTranslateEnabled={prefs.showTranslateEnabled}
                setShowTranslateEnabled={prefs.setShowTranslateEnabled}
                mutedChats={prefs.mutedChats}
                toggleMute={prefs.toggleMute}
                pinnedChats={prefs.pinnedChats}
                togglePinChat={prefs.togglePinChat}
                setShowEncryptionInfo={setShowEncryptionInfo}
                toggleArchive={prefs.toggleArchive}
                setEditNicknameChat={prefs.setEditNicknameChat}
                setNicknameInput={prefs.setNicknameInput}
                nicknames={prefs.nicknames}
                setShowInfoPanel={setShowInfoPanel}
                handleCopyMessage={handleCopyMessage}
                setForwardMessage={setForwardMessage}
                showTopReactions={showTopReactions}
                setShowTopReactions={setShowTopReactions}
                handleReactMessage={handleReactMessage}
                handlePinMessage={handlePinMessage}
                openEditMessage={openEditMessage}
                setTopInfoMessage={setTopInfoMessage}
                customWallpaper={customWallpaper}
                hasCustomWallpaper={hasCustomWallpaper}
                chatBackground={chatBackground}
                wallpaper={activeChatWallpaper}
                showBioBanner={showBioBanner}
                setShowBioBanner={setShowBioBanner}
                snapMode={snapMode}
                handleDeleteMessage={handleDeleteMessage}
                setReplyTo={setReplyTo}
                replyTo={replyTo}
                handleTranslate={handleTranslate}
                chatTranslationLang={chatTranslationLang}
                setChatTranslationLang={setChatTranslationLang}
                handleMessagePhotoSticker={handleMessagePhotoSticker}
                handlePlaceSticker={handlePlaceSticker}
                setPhotoReactionSource={setPhotoReactionSource}
                photoReactionSource={photoReactionSource}
                setCameraOpenRequest={setCameraOpenRequest}
                cameraOpenRequest={cameraOpenRequest}
                typingUsers={typingUsers}
                liveNotePreviews={liveNotePreviews}
                handleLiveNoteDraft={handleLiveNoteDraft}
                handleSendMessage={handleSendMessage}
                handleUpload={handleUpload}
                startLiveLocation={startLiveLocation}
                handleTyping={handleTyping}
                disappearingTtl={disappearingTtl}
                scheduleMessage={scheduleMessage}
            />

            {/* Chat & Group Info Drawer */}
            <ChatInfoDrawer
                showInfoPanel={showInfoPanel}
                setShowInfoPanel={setShowInfoPanel}
                visibleActiveChat={visibleActiveChat}
                user={user}
                token={token}
                messages={messages}
                groupRequests={groups.groupRequests}
                handleRespondRequest={groups.handleRespondRequest}
                handleToggleMuteGroup={groups.handleToggleMuteGroup}
                handleDeleteChat={handleDeleteChat}
                setChats={setChats}
                setActiveChat={setActiveChat}
                wallpaper={activeChatWallpaper}
                setWallpaper={value => saveChatWallpaperPref(visibleActiveChat?.id, { type: 'preset', value })}
                customWallpaper={customWallpaper}
                onCustomWallpaperChange={value => saveChatWallpaperPref(visibleActiveChat?.id, { type: 'image', value })}
                onResetWallpaper={() => saveChatWallpaperPref(visibleActiveChat?.id, null)}
                onUserUpdated={updateUser}
                chatLocked={visibleActiveChat ? lockedChatIds.includes(String(visibleActiveChat.id)) : false}
                onToggleChatLock={() => handleToggleChatLock(visibleActiveChat)}
                disappearingTtl={disappearingTtl}
                updateDisappearingTtl={updateDisappearingTtl}
                setShowChatDraw={setShowChatDraw}
                snapMode={snapMode}
                updateSnapMode={updateSnapMode}
                liveNoteEnabled={liveNoteEnabled}
                updateLiveNote={updateLiveNote}
                ringChatBell={ringChatBell}
                getOtherParticipant={getOtherParticipant}
                blockedUsers={blockedUsers}
                handleBlockUser={handleBlockUser}
                handleUnblockUser={handleUnblockUser}
                contactBusinessInfo={contactBusinessInfo}
                contactDpInputRef={contactDpInputRef}
                handleContactDpChange={handleContactDpChange}
                resetContactDp={resetContactDp}
                formatLastSeen={formatLastSeen}
            />

            {/* Calls Overlay */}
            <CallOverlayContainer
                showCallModal={calls.showCallModal}
                setShowCallModal={calls.setShowCallModal}
                callType={calls.callType}
                callRingState={calls.callRingState}
                preparedCallStreamRef={calls.preparedCallStreamRef}
                incomingCall={calls.incomingCall}
                acceptCall={calls.acceptCall}
                rejectCall={calls.rejectCall}
                activeChat={activeChat}
                setActiveChat={navigateToChat}
                fetchChats={fetchChats}
                token={token}
            />

            {showShoppingMarketplace && <ShopMarketplace
                token={token}
                user={user}
                initialShopId={new URLSearchParams(window.location.search).get('shop')}
                onClose={() => setShowShoppingMarketplace(false)}
                onManageShop={openShopBusinessTools}
                onStartChat={startShopChat}
                onStartCall={calls.startCallForChat}
                onShareProduct={shareMarketplaceProduct}
            />}

            {/* Heavy Feature Overlays */}
            <FeatureOverlays
                openComposerRequest={openComposerRequest}
                showReels={nav.showReels}
                setShowReels={nav.setShowReels}
                shareReelToChat={shareReelToChat}
                showSocial={nav.showSocial}
                setShowSocial={nav.setShowSocial}
                socialDeepLink={nav.socialDeepLink}
                setSocialDeepLink={nav.setSocialDeepLink}
                shareSocialPostToChat={shareSocialPostToChat}
                openSocialDirectMessage={openSocialDirectMessage}
                showSaskatAI={nav.showSaskatAI}
                setShowSaskatAI={nav.setShowSaskatAI}
                showSettings={nav.showSettings}
                setShowSettings={nav.setShowSettings}
                settingsInitialScreen={settingsInitialScreen}
                user={user}
                token={token}
                logout={logout}
                updateUser={updateUser}
                theme={prefs.theme}
                wallpaper={prefs.wallpaper}
                setTheme={prefs.setTheme}
                setWallpaper={prefs.setWallpaper}
                setShowSmartSpace={nav.setShowSmartSpace}
                smartSpaceButtonEnabled={nav.smartSpaceButtonEnabled}
                setSmartSpaceButtonEnabled={nav.setSmartSpaceButtonEnabled}
                showAiChat={nav.showAiChat}
                setShowAiChat={nav.setShowAiChat}
                chats={chatsVisibleToOtherFeatures}
                getOtherParticipant={getOtherParticipant}
                startCallForChat={calls.startCallForChat}
                fetchChats={fetchChats}
                showSmartSpace={nav.showSmartSpace}
                setActiveChat={navigateToChat}
                showNotifications={showNotifications}
                setShowNotifications={setShowNotifications}
                notifications={notifications}
                handleMarkSingleRead={handleMarkSingleRead}
                handleMarkAllRead={handleMarkAllRead}
                handleNotificationNavigate={(notif) => nav.handleNotificationNavigate(notif, setShowNotifications)}
                handleBirthdayWish={handleBirthdayWish}
                incomingCall={calls.incomingCall}
                showCallModal={calls.showCallModal}
                showPodlive={nav.showPodlive}
                setShowPodlive={nav.setShowPodlive}
                podliveInvite={nav.podliveInvite}
                setPodliveInvite={nav.setPodliveInvite}
                receivePodliveInvite={nav.receivePodliveInvite}
                updatePodliveLiveCount={nav.updatePodliveLiveCount}
                onAgentCommand={handleDucorAgentCommand}
                navCollapsed={nav.navCollapsed}
                initialReel={globalSearchReel}
                onInitialReelConsumed={() => setGlobalSearchReel(null)}
            />
            </div>

            <AppFeatureTour
                isOpen={showFeatureTour}
                onClose={() => setShowFeatureTour(false)}
                onOpenSettings={() => {
                    setShowNotifications(false);
                    setShowSearchModal(false);
                    nav.setShowSettings(true);
                }}
                user={user}
            />
            {incomingBells.map(bell => <IncomingChatBell key={bell.bellId} bell={bell} onSilence={bellId => setIncomingBells(current => current.filter(item => item.bellId !== bellId))} />)}
            <ChatPrivacyLockOverlay request={privacyUnlockRequest} pin={privacyPin} error={privacyPinError} onPinChange={setPrivacyPin} onSubmit={submitPrivacyUnlock} onCancel={cancelPrivacyUnlock} />
        </div>
    );
};

export default Home;
