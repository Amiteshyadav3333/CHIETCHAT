import React, { useEffect, useState } from 'react';
import axios from 'axios';
import {
    ArrowDownTrayIcon, ArrowLeftIcon, ArrowRightOnRectangleIcon, BellIcon, ChartBarIcon,
    ChatBubbleBottomCenterTextIcon, CheckBadgeIcon, ChevronRightIcon,
    ComputerDesktopIcon, ExclamationTriangleIcon, EyeSlashIcon, KeyIcon,
    LifebuoyIcon, LockClosedIcon, QuestionMarkCircleIcon, ShieldCheckIcon, InformationCircleIcon,
    ShoppingBagIcon, TrashIcon, UserCircleIcon, XMarkIcon, NoSymbolIcon,
    HeartIcon, ChatBubbleOvalLeftIcon, FilmIcon, PhotoIcon, SparklesIcon
} from '@heroicons/react/24/outline';
import { HeartIcon as HeartSolid } from '@heroicons/react/24/solid';
import { generateRecoveryCode, protectPrivateKeyWithPassword } from '../utils/encryption';
import { disablePushNotifications, enablePushNotifications } from '../utils/pushNotifications';
import { deleteDevicePrivateKey, loadDevicePrivateKey } from '../utils/secureKeyStore';
import AvatarCreator from './AvatarCreator';
import { INDIAN_LANGUAGES } from './AppLanguage';
import AboutCheetChat from './AboutCheetChat';
import { useBackHandler } from '../utils/backNavigation';
import {
    MESSAGE_SOUND_PRESETS,
    CALL_RINGTONE_PRESETS,
    getGlobalSoundSetting,
    saveGlobalCustomAudio,
    removeGlobalCustomAudio,
    setGlobalSoundPreset,
    previewSound,
    getGlobalCustomAudio,
} from '../utils/customNotificationSounds';
import { ensureDevicePin, verifyDevicePin } from '../utils/deviceLock';
import { getRazorpayUpiCheckoutConfig, getRazorpayUpiPrefill } from '../utils/razorpayCheckout';
import { getPremiumTier, getPremiumTierForPlan } from '../utils/premiumAccess';

const TITLES = {
    settings: 'Settings', profile: 'Profile', account: 'Account', privacy: 'Privacy',
    chats: 'Chats', notifications: 'Notifications', storage: 'Storage and data',
    business: 'Business tools', help: 'Help center', password: 'Change password',
    delete: 'Delete account', activity: 'Your Activity', sessions: 'Active Sessions',
    twofactor_setup: 'Enable 2FA', twofactor_disable: 'Disable 2FA', premium: 'Ducor Premium',
    about: 'About Ducor', guide: 'App Feature Guide & Tour'
};

const timeAgo = (dateStr) => {
    if (!dateStr) return '';
    const now = new Date();
    const date = new Date(dateStr);
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return `${diffDays}d ago`;
    const diffWeeks = Math.floor(diffDays / 7);
    if (diffWeeks < 5) return `${diffWeeks}w ago`;
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const businessDefaults = (user) => ({
    profile: { businessName: user?.username || '', category: 'Other', description: '', address: '', supportEmail: user?.email || '', supportPhone: user?.phone || '', websiteUrl: '', openingHours: '', catalogVisible: true, marketplaceEnabled: false },
    products: [],
    automation: { enabled: false, aiEnabled: false, welcomeMessage: '', awayMessage: '', keywordRules: {} },
    seller: { status: 'not_started', documents: [] },
    schedule: Array.from({ length: 7 }, (_, weekday) => ({ weekday, opensAt: '09:00', closesAt: '18:00', isClosed: weekday === 0, timezone: 'Asia/Kolkata' })),
    deliveryOptions: [], orders: [],
});

const normalizeBusinessData = (data, user) => {
    const defaults = businessDefaults(user);
    return {
        profile: { ...defaults.profile, ...(data?.profile || {}) },
        products: Array.isArray(data?.products) ? data.products.filter(Boolean) : [],
        automation: { ...defaults.automation, ...(data?.automation || {}), keywordRules: data?.automation?.keywordRules || {} },
        seller: data?.seller || { status: 'not_started', documents: [] },
        schedule: Array.from({ length: 7 }, (_, weekday) => ({ ...defaults.schedule[weekday], ...(data?.schedule || []).find(day => day.weekday === weekday) })),
        deliveryOptions: Array.isArray(data?.deliveryOptions) ? data.deliveryOptions : [],
        orders: Array.isArray(data?.orders) ? data.orders : [],
        affiliateCommissions: Array.isArray(data?.affiliateCommissions) ? data.affiliateCommissions : [],
    };
};

const loadPremiumCheckout = () => new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve();
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Secure checkout could not load.'));
    document.head.appendChild(script);
});

const SettingsModal = ({ user, token, onClose, onLogout, onUserUpdate, theme, wallpaper, onThemeChange, onWallpaperChange, smartSpaceButtonEnabled, onSmartSpaceButtonChange, initialScreen = 'settings' }) => {
    const sellerSetupEntry = initialScreen === 'seller-setup';
    const serverUi = user?.uiPreferences || {};
    const [screen, setScreen] = useState(sellerSetupEntry ? 'business' : initialScreen);
    const [message, setMessage] = useState(null);
    const [busy, setBusy] = useState(false);
    const [businessTitle, setBusinessTitle] = useState(sellerSetupEntry ? 'Seller setup & hours' : 'Business tools');
    const [referralStatus, setReferralStatus] = useState(null);
    const [referralInput, setReferralInput] = useState('');
    const [premiumBusy, setPremiumBusy] = useState(false);
    const [premiumSubscription, setPremiumSubscription] = useState(null);
    const [premiumCheckoutConfig, setPremiumCheckoutConfig] = useState(null);
    const [selectedPremiumPlan, setSelectedPremiumPlan] = useState('medium_monthly');
    const [profile, setProfile] = useState({
        username: user?.username || '',
        bio: user?.bio || '',
        websiteUrl: user?.websiteUrl || '',
        platformId: user?.platformId || '',
        gender: user?.gender || '',
        birthDate: user?.birthDate || '',
        college: user?.college || '',
        location: user?.location || ''
    });
    const [passwords, setPasswords] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
    
    // Sessions and 2FA states
    const [sessionsList, setSessionsList] = useState([]);
    const [twoFactorSetupData, setTwoFactorSetupData] = useState(null);
    const [twoFactorCode, setTwoFactorCode] = useState('');
    const [twoFactorPassword, setTwoFactorPassword] = useState('');
    const [twoFactorDisablePassword, setTwoFactorDisablePassword] = useState('');

    // Activity state
    const [activityTab, setActivityTab] = useState('blocked');
    const [activityLoading, setActivityLoading] = useState(false);
    const [blockedUsers, setBlockedUsers] = useState([]);
    const [activityData, setActivityData] = useState({ likedReels: [], likedPosts: [], reelComments: [], postComments: [] });
    const [deletion, setDeletion] = useState({ password: '', confirmation: '' });
    const [prefs, setPrefs] = useState(() => ({
        hideLastSeen: user?.hideLastSeen || false,
        hideOnlineStatus: user?.hideOnlineStatus || false,
        readReceipts: user?.readReceipts !== false,
        incognitoKeyboard: serverUi.incognitoKeyboard ?? localStorage.getItem('incognito_keyboard') === '1',
        messageSounds: localStorage.getItem('message_sounds') !== '0',
        desktopAlerts: localStorage.getItem('desktop_alerts') !== '0',
        callSounds: localStorage.getItem('call_sounds') !== '0',
        mediaAutoDownload: localStorage.getItem('media_auto_download') !== '0',
        dataSaver: localStorage.getItem('data_saver') === '1',
        hdMedia: localStorage.getItem('hd_media') === '1',
        screenshotAlerts: localStorage.getItem('screenshot_alerts') === '1',
        spamDetection: localStorage.getItem('spam_detection') !== '0',
        appLock: localStorage.getItem('app_lock_enabled') === '1',
        chatAreaLock: localStorage.getItem(`chat_area_lock_enabled_${user?.id || 'default'}`) === '1',
        animatedTheme: serverUi.animatedTheme ?? localStorage.getItem('animated_theme') === '1',
        autoReply: localStorage.getItem('business_auto_reply') === '1',
        showCatalog: localStorage.getItem('business_catalog') === '1',
        snapModeDefault: serverUi.snapModeDefault ?? localStorage.getItem('snap_mode_default') === '1',
        reelsAutoplay: serverUi.reelsAutoplay ?? localStorage.getItem('reels_autoplay') !== '0',
        reelsMuted: serverUi.reelsMuted ?? localStorage.getItem('reels_muted') === '1',
        reelsDataSaver: serverUi.reelsDataSaver ?? localStorage.getItem('reels_data_saver') === '1',
        socialAutoplayVideos: serverUi.socialAutoplayVideos ?? localStorage.getItem('social_autoplay_videos') === '1',
        socialMutedVideos: serverUi.socialMutedVideos ?? localStorage.getItem('social_muted_videos') !== '0',
    }));
    const [reelsDefaultFeed, setReelsDefaultFeed] = useState(() => serverUi.reelsDefaultFeed || localStorage.getItem('reels_default_feed') || 'foryou');
    const [socialDefaultFeed, setSocialDefaultFeed] = useState(() => serverUi.socialDefaultFeed
        || localStorage.getItem(`social_default_feed_${user?.id || 'default'}`)
        || 'for-you');
    const [fontSize, setFontSize] = useState(() => serverUi.fontSize || localStorage.getItem('chat_font_size') || 'medium');
    const [bubbleColor, setBubbleColor] = useState(() => serverUi.bubbleColor || localStorage.getItem('chat_bubble_color') || '#00a884');
    const [storyPrivacy, setStoryPrivacy] = useState(() => user?.storyPrivacy || localStorage.getItem('story_privacy') || 'contacts');
    const [profilePrivacy, setProfilePrivacy] = useState(() => user?.profilePhotoPrivacy || localStorage.getItem('profile_photo_privacy_mode') || 'everyone');
    const [storyExceptions, setStoryExceptions] = useState(() => user?.storyPrivacyExceptions || localStorage.getItem('story_privacy_exceptions') || '');
    const [profileExceptions, setProfileExceptions] = useState(() => user?.profilePhotoExceptions || localStorage.getItem('profile_privacy_exceptions') || '');
    const [lastSeenExceptions, setLastSeenExceptions] = useState(() => user?.lastSeenExceptions || '');
    const [phonePrivacy, setPhonePrivacy] = useState(() => user?.phoneNumberPrivacy || 'nobody');
    const [customFont, setCustomFont] = useState(() => serverUi.customFont || localStorage.getItem('chat_custom_font') || 'system');
    const [globalMsgSound, setGlobalMsgSound] = useState(() => getGlobalSoundSetting('msg'));
    const [globalCallSound, setGlobalCallSound] = useState(() => getGlobalSoundSetting('call'));
    const [soundPreviewType, setSoundPreviewType] = useState(null);
    const soundPreviewRef = React.useRef(null);

    useEffect(() => {
        const handleSoundUpdate = (e) => {
            if (e.detail?.chatId === 'global') {
                if (e.detail.type === 'msg') setGlobalMsgSound(getGlobalSoundSetting('msg'));
                if (e.detail.type === 'call') setGlobalCallSound(getGlobalSoundSetting('call'));
            }
        };
        window.addEventListener('cheetchat-sound-config-updated', handleSoundUpdate);
        return () => {
            window.removeEventListener('cheetchat-sound-config-updated', handleSoundUpdate);
            if (soundPreviewRef.current) {
                try { soundPreviewRef.current.stop(); } catch {}
                soundPreviewRef.current = null;
            }
        };
    }, []);

    const stopSoundPreview = () => {
        if (soundPreviewRef.current) {
            try { soundPreviewRef.current.stop(); } catch {}
            soundPreviewRef.current = null;
        }
        setSoundPreviewType(null);
    };

    const handlePreviewGlobalSound = async (type) => {
        if (soundPreviewType === type) {
            stopSoundPreview();
            return;
        }
        stopSoundPreview();

        const config = type === 'msg' ? globalMsgSound : globalCallSound;
        let customAudio = null;
        if (config.hasCustomAudio) {
            customAudio = await getGlobalCustomAudio(type);
        }

        const controller = previewSound(type, config.presetId, customAudio);
        soundPreviewRef.current = controller;
        setSoundPreviewType(type);

        setTimeout(() => {
            if (soundPreviewRef.current === controller) {
                stopSoundPreview();
            }
        }, type === 'msg' ? 1500 : 7000);
    };

    const handleUploadGlobalSong = async (type, file) => {
        if (!file) return;
        if (!file.type.startsWith('audio/') && !/\.(mp3|wav|m4a|aac|ogg|opus|flac)$/i.test(file.name)) {
            setMessage({ type: 'error', text: 'Please choose a valid audio or song file (MP3, M4A, WAV, etc.)' });
            return;
        }
        try {
            stopSoundPreview();
            await saveGlobalCustomAudio(type, file);
            const updated = getGlobalSoundSetting(type);
            if (type === 'msg') setGlobalMsgSound(updated);
            else setGlobalCallSound(updated);
            setMessage({ type: 'success', text: `${type === 'msg' ? 'Message sound' : 'Call ringtone'} song updated to "${file.name}"!` });
        } catch (err) {
            console.error('Failed to save audio file', err);
            setMessage({ type: 'error', text: 'Could not save audio file.' });
        }
    };

    const handleRemoveGlobalSong = async (type) => {
        stopSoundPreview();
        await removeGlobalCustomAudio(type);
        const updated = getGlobalSoundSetting(type);
        if (type === 'msg') setGlobalMsgSound(updated);
        else setGlobalCallSound(updated);
        setMessage({ type: 'success', text: `${type === 'msg' ? 'Message sound' : 'Call ringtone'} song removed. Restored to default.` });
    };

    const [businessData, setBusinessData] = useState(() => businessDefaults(user));
    const [businessAnalytics, setBusinessAnalytics] = useState(null);
    const [newProduct, setNewProduct] = useState({ name: '', description: '', price: '', imageUrl: '', inStock: true, affiliateCommissionPercent: '0' });
    const [sellerForm, setSellerForm] = useState({ legalName: '', sellerType: 'individual', businessAddress: '', returnAddress: '', taxIdentifier: '', registrationNumber: '' });
    const [deliveryForm, setDeliveryForm] = useState({ mode: 'seller_delivery', label: 'Local delivery', area: '', fee: '0', etaDays: '1' });
    const [editingPriceId, setEditingPriceId] = useState(null);
    const [editingPrice, setEditingPrice] = useState('');
    const [keywordRulesText, setKeywordRulesText] = useState('');
    const [appLanguage, setAppLanguage] = useState(() => localStorage.getItem('app_language') || 'en');
    const [showDownloadPopup, setShowDownloadPopup] = useState(false);

    const changeLanguage = value => {
        setAppLanguage(value);
        localStorage.setItem('app_language', value);
        persistUi({ appLanguage: value });
        window.dispatchEvent(new Event('cheetchat-language-changed'));
    };

    const uploadCustomWallpaper = file => {
        if (!file?.type.startsWith('image/')) return setMessage({ type: 'error', text: 'Choose a valid image file.' });
        if (file.size > 12 * 1024 * 1024) return setMessage({ type: 'error', text: 'Wallpaper must be 12 MB or smaller.' });
        const image = new Image();
        const source = URL.createObjectURL(file);
        image.onload = () => {
            const scale = Math.min(1, 1920 / image.width, 1920 / image.height);
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
            canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
            const value = canvas.toDataURL('image/jpeg', 0.82); URL.revokeObjectURL(source);
            try {
                localStorage.setItem('custom_chat_wallpaper', value); onWallpaperChange?.('custom'); persistUi({ wallpaper: 'custom' });
                setMessage({ type: 'success', text: 'Custom wallpaper applied on this device.' });
            } catch { setMessage({ type: 'error', text: 'This image is too large to save. Choose a smaller picture.' }); }
        };
        image.onerror = () => { URL.revokeObjectURL(source); setMessage({ type: 'error', text: 'Could not read this image.' }); };
        image.src = source;
    };

    const go = (next) => {
        setMessage(null);
        setScreen(next);
    };

    const persistUi = async (change) => {
        try {
            const res = await axios.put('/api/user/preferences', change, { headers: { Authorization: `Bearer ${token}` } });
            onUserUpdate?.({ ...user, uiPreferences: res.data.uiPreferences });
            window.dispatchEvent(new CustomEvent('cheetchat-preferences-updated', { detail: res.data.uiPreferences }));
            return true;
        } catch (error) {
            console.error('Could not sync customization', error);
            setMessage({ type: 'error', text: 'The setting could not be saved. Please try again.' });
            return false;
        }
    };

    const persistPrivacy = async (change) => {
        try {
            const res = await axios.put('/api/user/privacy', change, { headers: { Authorization: `Bearer ${token}` } });
            onUserUpdate?.(res.data);
        } catch (error) {
            console.error('Could not sync privacy', error);
        }
    };

    const togglePref = async (name, storageKey) => {
        if (name === 'desktopAlerts') {
            try {
                if (!prefs.desktopAlerts) await enablePushNotifications(token);
                else await disablePushNotifications(token);
            } catch (error) {
                setMessage({ type: 'error', text: error.message || 'Could not update notifications.' });
                return;
            }
        }
        const previous = prefs[name];
        const next = !previous;
        setPrefs(current => ({ ...current, [name]: next }));
        localStorage.setItem(storageKey, next ? '1' : '0');
        if (!await persistUi({ [name]: next })) {
            setPrefs(current => ({ ...current, [name]: previous }));
            localStorage.setItem(storageKey, previous ? '1' : '0');
        }
    };

    const choosePreference = (stateSetter, storageKey, apiKey, value) => {
        stateSetter(value);
        localStorage.setItem(storageKey, value);
        persistUi({ [apiKey]: value });
    };

    const toggleAppLock = async () => {
        if (prefs.appLock) {
            const pin = window.prompt('Enter the current device PIN to disable app lock:');
            if (!pin) return;
            const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin)))).map(byte => byte.toString(16).padStart(2, '0')).join('');
            if (hash !== localStorage.getItem('app_lock_pin_hash')) return setMessage({ type: 'error', text: 'Incorrect device PIN.' });
            const userKey = user?.id || 'default';
            const chatAreaStillLocked = localStorage.getItem(`chat_area_lock_enabled_${userKey}`) === '1';
            let hasLockedChats = false;
            try { hasLockedChats = JSON.parse(localStorage.getItem(`chat_locked_ids_${userKey}`) || '[]').length > 0; } catch { /* Ignore malformed local lock metadata. */ }
            if (!chatAreaStillLocked && !hasLockedChats) localStorage.removeItem('app_lock_pin_hash');
            localStorage.setItem('app_lock_enabled', '0');
            setPrefs(current => ({ ...current, appLock: false }));
            if (chatAreaStillLocked || hasLockedChats) setMessage({ type: 'success', text: 'App lock is off. Your chat privacy locks still use this PIN.' });
            return;
        }
        const pin = window.prompt('Create a 4–6 digit PIN for this browser:');
        if (!/^\d{4,6}$/.test(pin || '')) return setMessage({ type: 'error', text: 'PIN must contain 4–6 digits.' });
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin)))).map(byte => byte.toString(16).padStart(2, '0')).join('');
        localStorage.setItem('app_lock_pin_hash', hash);
        localStorage.setItem('app_lock_enabled', '1');
        setPrefs(current => ({ ...current, appLock: true }));
        setMessage({ type: 'success', text: 'App lock enabled for this browser.' });
    };

    const toggleChatAreaLock = async () => {
        const key = `chat_area_lock_enabled_${user?.id || 'default'}`;
        if (!prefs.chatAreaLock) {
            if (!await ensureDevicePin()) return;
            localStorage.setItem(key, '1');
            setPrefs(current => ({ ...current, chatAreaLock: true }));
            window.dispatchEvent(new CustomEvent('chat-area-lock-changed', { detail: { userId: user?.id, enabled: true } }));
            setMessage({ type: 'success', text: 'Chat area locked. Social and Reels remain open.' });
            return;
        }
        const pin = window.prompt('Enter your privacy PIN to unlock the chat area:');
        if (!pin) return;
        if (!await verifyDevicePin(pin)) return setMessage({ type: 'error', text: 'Incorrect privacy PIN.' });
        localStorage.setItem(key, '0');
        setPrefs(current => ({ ...current, chatAreaLock: false }));
        window.dispatchEvent(new CustomEvent('chat-area-lock-changed', { detail: { userId: user?.id, enabled: false } }));
        setMessage({ type: 'success', text: 'Chat area lock disabled.' });
    };

    const handleTogglePrivacy = async (field, value) => {
        const previous = prefs[field];
        setPrefs(prev => ({ ...prev, [field]: value }));
        localStorage.setItem(
            field === 'hideLastSeen' ? 'hide_last_seen' 
            : field === 'hideOnlineStatus' ? 'hide_online_status' 
            : 'read_receipts', 
            value ? '1' : '0'
        );
        try {
            const payload = {};
            if (field === 'hideLastSeen') payload.hideLastSeen = value;
            if (field === 'hideOnlineStatus') payload.hideOnlineStatus = value;
            if (field === 'readReceipts') payload.readReceipts = value;
            
            const res = await axios.put('/api/user/privacy', payload, {
                headers: { Authorization: `Bearer ${token}` }
            });
            onUserUpdate?.(res.data);
        } catch (err) {
            console.error("Failed to update privacy on server:", err);
            setPrefs(prev => ({ ...prev, [field]: previous }));
            localStorage.setItem(
                field === 'hideLastSeen' ? 'hide_last_seen' : field === 'hideOnlineStatus' ? 'hide_online_status' : 'read_receipts',
                previous ? '1' : '0'
            );
            setMessage({ type: 'error', text: err.response?.data?.error || 'Privacy setting could not be saved.' });
        }
    };

    const fetchSessions = async () => {
        try {
            const res = await axios.get('/api/auth/sessions', { headers: { Authorization: `Bearer ${token}` } });
            setSessionsList(res.data);
        } catch (err) { console.error("Error fetching sessions:", err); }
    };

    const handleRevokeSession = async (sessionId) => {
        try {
            await axios.delete(`/api/auth/sessions/${sessionId}`, { headers: { Authorization: `Bearer ${token}` } });
            setSessionsList(prev => prev.filter(s => s.id !== sessionId));
        } catch (err) {
            alert(err.response?.data?.error || 'Unable to revoke session');
        }
    };

    const handleSetup2FA = async (event) => {
        event?.preventDefault();
        setBusy(true);
        setMessage(null);
        try {
            const res = await axios.post('/api/auth/2fa/setup', { password: twoFactorPassword }, { headers: { Authorization: `Bearer ${token}` } });
            setTwoFactorSetupData(res.data);
            setTwoFactorCode('');
            setMessage({ type: 'success', text: `Verification code sent to ${res.data.maskedEmail}.` });
        } catch (err) {
            setMessage({ type: 'error', text: err.response?.data?.error || 'Failed to start 2FA setup' });
        } finally {
            setBusy(false);
        }
    };

    const handleEnable2FA = async (e) => {
        e.preventDefault();
        if (!twoFactorSetupData || !twoFactorCode) return;
        setBusy(true);
        setMessage(null);
        try {
            const res = await axios.post('/api/auth/2fa/enable', {
                token: twoFactorCode
            }, { headers: { Authorization: `Bearer ${token}` } });
            onUserUpdate?.(res.data.user);
            setMessage({ type: 'success', text: res.data.message });
            go('account');
        } catch (err) {
            setMessage({ type: 'error', text: err.response?.data?.error || 'Verification failed' });
        } finally {
            setBusy(false);
        }
    };

    const handleDisable2FA = async (e) => {
        e.preventDefault();
        setBusy(true);
        setMessage(null);
        try {
            const res = await axios.post('/api/auth/2fa/disable', {
                password: twoFactorDisablePassword
            }, { headers: { Authorization: `Bearer ${token}` } });
            onUserUpdate?.(res.data.user);
            setTwoFactorDisablePassword('');
            setMessage({ type: 'success', text: res.data.message });
            go('account');
        } catch (err) {
            setMessage({ type: 'error', text: err.response?.data?.error || 'Failed to disable 2FA' });
        } finally {
            setBusy(false);
        }
    };

    const fetchBusiness = async (title) => {
        setBusy(true);
        try {
            const requests = [axios.get('/api/business/me', { headers: { Authorization: `Bearer ${token}` } })];
            if (title === 'Analytics dashboard') requests.push(axios.get('/api/business/analytics', { headers: { Authorization: `Bearer ${token}` } }));
            const [businessRes, analyticsRes] = await Promise.all(requests);
            const normalizedBusiness = normalizeBusinessData(businessRes.data, user);
            setBusinessData(normalizedBusiness);
            setKeywordRulesText(Object.entries(normalizedBusiness.automation.keywordRules).map(([key, value]) => `${key} => ${value}`).join('\n'));
            if (analyticsRes) setBusinessAnalytics(analyticsRes.data);
        } catch (err) {
            setMessage({ type: 'error', text: err.response?.data?.error || 'Could not load business tools.' });
        } finally { setBusy(false); }
    };

    const openBusiness = (title) => {
        setBusinessTitle(title);
        go('business');
        fetchBusiness(title);
    };

    useEffect(() => {
        if (sellerSetupEntry) fetchBusiness('Seller setup & hours');
    }, []);

    const saveBusinessProfile = async (event) => {
        event.preventDefault(); setBusy(true); setMessage(null);
        try {
            const res = await axios.put('/api/business/profile', businessData.profile, { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, profile: res.data }));
            setMessage({ type: 'success', text: 'Business profile saved.' });
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not save business profile.' }); }
        finally { setBusy(false); }
    };

    const submitSellerRegistration = async event => {
        event.preventDefault(); setBusy(true); setMessage(null);
        try {
            const { data } = await axios.post('/api/business/seller', sellerForm, { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, seller: data.seller }));
            setMessage({ type: 'success', text: 'Seller details saved. Upload the required documents, then submit for review.' });
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not submit seller application.' }); }
        finally { setBusy(false); }
    };

    const uploadSellerDocument = async (documentType, file) => {
        if (!file) return;
        setBusy(true); setMessage(null);
        try {
            const form = new FormData(); form.append('documentType', documentType); form.append('file', file);
            await axios.post('/api/business/seller/documents', form, { headers: { Authorization: `Bearer ${token}` } });
            const { data } = await axios.get('/api/business/me', { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, seller: data.seller }));
            setMessage({ type: 'success', text: 'Verification document uploaded securely.' });
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not upload document.' }); }
        finally { setBusy(false); }
    };

    const submitSellerApplication = async () => {
        setBusy(true); setMessage(null);
        try {
            const { data } = await axios.post('/api/business/seller/submit', {}, { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, seller: { ...current.seller, ...data.seller, documents: data.documents || current.seller.documents } }));
            setMessage({ type: 'success', text: 'Seller application submitted for review.' });
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not submit application.' }); }
        finally { setBusy(false); }
    };

    const saveShopSchedule = async event => {
        event.preventDefault(); setBusy(true); setMessage(null);
        try {
            const days = businessData.schedule;
            await axios.put('/api/business/schedule', { days, timezone: days[0]?.timezone || 'Asia/Kolkata' }, { headers: { Authorization: `Bearer ${token}` } });
            setMessage({ type: 'success', text: 'Shop opening hours saved.' });
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not save shop hours.' }); }
        finally { setBusy(false); }
    };

    const addDeliveryOption = async event => {
        event.preventDefault(); setBusy(true); setMessage(null);
        try {
            const { data } = await axios.post('/api/business/delivery-options', deliveryForm, { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, deliveryOptions: [...current.deliveryOptions, data] }));
            setMessage({ type: 'success', text: 'Delivery option added.' });
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not add delivery option.' }); }
        finally { setBusy(false); }
    };

    const updateMarketplaceOrder = async (orderId, status) => {
        setBusy(true);
        try {
            const payload = status === 'seller_confirmed' ? { orderId, paymentStatus: status } : { orderId, status };
            const { data } = await axios.put('/api/business/orders', payload, { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, orders: current.orders.map(order => order.id === orderId ? data : order) }));
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not update order.' }); }
        finally { setBusy(false); }
    };

    const addCatalogProduct = async (event) => {
        event.preventDefault(); setBusy(true); setMessage(null);
        try {
            const res = await axios.post('/api/business/products', { ...newProduct, affiliateCommissionBps: Math.round(Number(newProduct.affiliateCommissionPercent || 0) * 100) }, { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, products: [res.data, ...current.products] }));
            setNewProduct({ name: '', description: '', price: '', imageUrl: '', inStock: true, affiliateCommissionPercent: '0' });
            setMessage({ type: 'success', text: 'Product added to catalog.' });
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not add product.' }); }
        finally { setBusy(false); }
    };

    const deleteCatalogProduct = async (productId) => {
        try {
            await axios.delete(`/api/business/products/${productId}`, { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, products: current.products.filter(product => product.id !== productId) }));
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not delete product.' }); }
    };

    const saveCatalogPrice = async (productId) => {
        const price = Number(editingPrice);
        if (!Number.isFinite(price) || price < 0) {
            setMessage({ type: 'error', text: 'Enter a valid product price.' });
            return;
        }
        setBusy(true);
        try {
            const res = await axios.put(`/api/business/products/${productId}`, { price }, { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, products: current.products.map(product => product.id === productId ? res.data : product) }));
            setEditingPriceId(null);
            setMessage({ type: 'success', text: 'Product price updated.' });
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not update price.' }); }
        finally { setBusy(false); }
    };

    const saveBusinessAutomation = async (event) => {
        event.preventDefault(); setBusy(true); setMessage(null);
        const keywordRules = {};
        keywordRulesText.split('\n').forEach(line => {
            const splitAt = line.indexOf('=>');
            if (splitAt > 0) keywordRules[line.slice(0, splitAt).trim()] = line.slice(splitAt + 2).trim();
        });
        try {
            const res = await axios.put('/api/business/automation', { ...businessData.automation, keywordRules }, { headers: { Authorization: `Bearer ${token}` } });
            setBusinessData(current => ({ ...current, automation: res.data }));
            window.dispatchEvent(new Event('cheetchat-business-automation-updated'));
            setMessage({ type: 'success', text: 'Auto reply settings saved.' });
        } catch (err) { setMessage({ type: 'error', text: err.response?.data?.error || 'Could not save automation.' }); }
        finally { setBusy(false); }
    };

    const fetchActivity = async () => {
        setActivityLoading(true);
        try {
            const [blockedRes, activityRes] = await Promise.all([
                axios.get('/api/user/blocked-details', { headers: { Authorization: `Bearer ${token}` } }),
                axios.get('/api/user/activity', { headers: { Authorization: `Bearer ${token}` } })
            ]);
            setBlockedUsers(blockedRes.data);
            setActivityData(activityRes.data);
        } catch (err) { console.error(err); }
        finally { setActivityLoading(false); }
    };

    const handleUnblockFromActivity = async (userId) => {
        try {
            await axios.post('/api/user/unblock', { userId }, { headers: { Authorization: `Bearer ${token}` } });
            setBlockedUsers(prev => prev.filter(b => b.user.id !== userId));
        } catch (err) { console.error(err); }
    };

    const submitProfile = async (event) => {
        event.preventDefault();
        setBusy(true);
        setMessage(null);
        try {
            const res = await axios.post('/api/users/profile', profile, { headers: { Authorization: `Bearer ${token}` } });
            onUserUpdate?.(res.data);
            setMessage({ type: 'success', text: 'Profile updated successfully.' });
        } catch (error) {
            setMessage({ type: 'error', text: error.response?.data?.error || 'Unable to update profile.' });
        } finally {
            setBusy(false);
        }
    };

    const changePassword = async (event) => {
        event.preventDefault();
        if (passwords.newPassword !== passwords.confirmPassword) {
            setMessage({ type: 'error', text: 'New passwords do not match.' });
            return;
        }
        setBusy(true);
        setMessage(null);
        try {
            const privateKey = await loadDevicePrivateKey(user.id);
            if (!privateKey) {
                throw new Error('Chat recovery key is missing on this device. Password change is blocked to protect old messages.');
            }
            const encryptedPrivateKey = await protectPrivateKeyWithPassword(privateKey, passwords.newPassword);
            const res = await axios.post('/api/account/change-password', {
                currentPassword: passwords.currentPassword,
                newPassword: passwords.newPassword,
                encryptedPrivateKey,
            }, { headers: { Authorization: `Bearer ${token}` } });
            setPasswords({ currentPassword: '', newPassword: '', confirmPassword: '' });
            setMessage({ type: 'success', text: res.data.message });
        } catch (error) {
            setMessage({ type: 'error', text: error.response?.data?.error || error.message || 'Unable to change password.' });
        } finally {
            setBusy(false);
        }
    };

    const createRecoveryCode = async () => {
        if (user?.recoveryKeyEnabled && !window.confirm('Replace your existing recovery code? The old code will stop working.')) return;
        setBusy(true);
        setMessage(null);
        try {
            const privateKey = await loadDevicePrivateKey(user.id);
            if (!privateKey) throw new Error('This device does not have your chat key. Sign in on a trusted device first.');
            const recoveryCode = generateRecoveryCode();
            const encryptedRecoveryKey = await protectPrivateKeyWithPassword(privateKey, recoveryCode);
            await axios.post('/api/user/recovery-key', { encryptedRecoveryKey }, { headers: { Authorization: `Bearer ${token}` } });
            sessionStorage.setItem('recovery_code_once', recoveryCode);
            window.location.assign('/recovery-code');
        } catch (error) {
            setMessage({ type: 'error', text: error.response?.data?.error || error.message || 'Unable to create recovery code.' });
            setBusy(false);
        }
    };

    const deleteAccount = async (event) => {
        event.preventDefault();
        setBusy(true);
        setMessage(null);
        try {
            await axios.delete('/api/account', {
                headers: { Authorization: `Bearer ${token}` },
                data: deletion,
            });
            await deleteDevicePrivateKey(user.id);
            onLogout();
            onClose();
        } catch (error) {
            setMessage({ type: 'error', text: error.response?.data?.error || 'Unable to delete account.' });
            setBusy(false);
        }
    };

    const openLegal = (path) => window.open(path, '_blank', 'noopener,noreferrer');

    const openPremium = async () => {
        go('premium');
        try {
            const headers = { Authorization: `Bearer ${token}` };
            const [referral, subscription, config] = await Promise.allSettled([
                axios.get('/api/premium/referral', { headers }),
                axios.get('/api/premium/subscription', { headers }),
                axios.get('/api/payments/config', { headers }),
            ]);
            if (referral.status === 'fulfilled') setReferralStatus(referral.value.data);
            if (subscription.status === 'fulfilled') setPremiumSubscription(subscription.value.data.subscription);
            else {
                setPremiumSubscription(null);
                throw subscription.reason;
            }
            if (config.status === 'fulfilled') setPremiumCheckoutConfig(config.value.data);
            else setPremiumCheckoutConfig(null);
        }
        catch (error) { setMessage({ type: 'error', text: error.response?.data?.error || 'Could not load Premium progress.' }); }
    };

    const applyReferral = async () => {
        if (!referralInput.trim()) return;
        setBusy(true); setMessage(null);
        try {
            const { data } = await axios.post('/api/premium/referral/apply', { code: referralInput.trim() }, { headers: { Authorization: `Bearer ${token}` } });
            setReferralInput(''); setMessage({ type: 'success', text: data.message });
        } catch (error) { setMessage({ type: 'error', text: error.response?.data?.error || 'Could not apply coupon.' }); }
        finally { setBusy(false); }
    };

    const startPremiumCheckout = async (autopay) => {
        setPremiumBusy(true); setMessage(null);
        try {
            await loadPremiumCheckout();
            const headers = { Authorization: `Bearer ${token}` };
            const requestId = crypto.randomUUID().replaceAll('-', '_');
            const { data } = await axios.post(autopay ? '/api/premium/subscription' : '/api/premium/order', { clientRequestId: requestId, planCode: selectedPremiumPlan }, { headers });
            if (autopay) {
                const subscription = data.subscription;
                setPremiumSubscription(subscription);
                if (!['created', 'pending'].includes(subscription.status)) {
                    setMessage({ type: 'success', text: 'Manage your existing AutoPay in Premium settings.' });
                    setPremiumBusy(false);
                    return;
                }
            }
            const checkout = new window.Razorpay({
                key: data.checkout.keyId,
                name: 'Ducor Premium',
                description: `${(premiumCheckoutConfig?.premiumPlans || []).find(plan => plan.code === selectedPremiumPlan)?.name || 'Ducor Premium'} · ${autopay ? 'recurring autopay' : 'one-time access'}`,
                prefill: getRazorpayUpiPrefill(user),
                config: getRazorpayUpiCheckoutConfig({ autopay }),
                ...(autopay ? { subscription_id: data.subscription.providerSubscriptionId } : {
                    order_id: data.payment.providerOrderId, amount: Math.round(data.payment.amount * 100), currency: data.payment.currency,
                }),
                handler: async (result) => {
                    try {
                        if (autopay) {
                            const verified = await axios.post('/api/premium/subscription/verify', result, { headers });
                            setPremiumSubscription(verified.data.subscription);
                            if (verified.data.premiumActive) {
                                onUserUpdate?.({ ...user, isPremium: true, premiumTier: getPremiumTierForPlan(selectedPremiumPlan), premiumPlanCode: selectedPremiumPlan, premiumExpiresAt: verified.data.premiumExpiresAt });
                                setMessage({ type: 'success', text: 'Subscription payment verified. Premium is active.' });
                            } else {
                                setMessage({ type: 'success', text: 'Autopay mandate authorized. Premium will activate after Razorpay confirms the plan charge.' });
                            }
                        } else {
                            const verified = await axios.post(`/api/payments/orders/${data.payment.id}/verify`, result, { headers });
                            if (verified.data.status === 'approved') {
                                onUserUpdate?.({ ...user, isPremium: true, premiumTier: getPremiumTierForPlan(selectedPremiumPlan), premiumPlanCode: selectedPremiumPlan, premiumExpiresAt: verified.data.premiumExpiresAt });
                                setMessage({ type: 'success', text: 'Payment verified. Premium is active for the selected period.' });
                            } else {
                                setMessage({ type: 'success', text: 'Payment authorization received. Premium will activate once Razorpay confirms capture.' });
                            }
                        }
                        const refreshed = await axios.get('/api/premium/referral', { headers });
                        setReferralStatus(refreshed.data);
                    } catch (verifyError) {
                        setMessage({ type: 'error', text: verifyError.response?.data?.error || 'Payment verification is still pending. Refresh shortly.' });
                    } finally { setPremiumBusy(false); }
                },
                modal: { ondismiss: () => setPremiumBusy(false) },
                theme: { color: '#8b5cf6' },
            });
            checkout.on('payment.failed', () => { setPremiumBusy(false); setMessage({ type: 'error', text: 'Payment did not complete. You can try again.' }); });
            checkout.open();
        } catch (error) {
            setPremiumBusy(false);
            setMessage({ type: 'error', text: error.response?.data?.error || error.message || 'Could not start Premium checkout.' });
        }
    };

    const cancelPremiumAutopay = async () => {
        if (!window.confirm('Cancel your Premium Autopay mandate? Your current paid access stays active until its expiry date.')) return;
        setPremiumBusy(true);
        try {
            const { data } = await axios.post('/api/premium/subscription/cancel', { subscriptionId: premiumSubscription.id }, { headers: { Authorization: `Bearer ${token}` } });
            setPremiumSubscription(data.subscription);
            setMessage({ type: 'success', text: 'Autopay cancelled. Any already-paid Premium time remains available.' });
        } catch (error) { setMessage({ type: 'error', text: error.response?.data?.error || 'Could not cancel Autopay.' }); }
        finally { setPremiumBusy(false); }
    };

    const handleSubscreenBack = () => {
        if (['password', 'delete', 'sessions', 'twofactor_setup', 'twofactor_disable'].includes(screen)) {
            go('account');
        } else {
            go('settings');
        }
    };
    useBackHandler(screen !== 'settings', handleSubscreenBack, 'settings-subscreen');

    return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-0 backdrop-blur-sm sm:p-4">
            <div className="flex h-[100dvh] w-full max-w-3xl flex-col overflow-hidden bg-[#111b21] shadow-2xl sm:h-[88vh] sm:rounded-xl sm:border sm:border-gray-800">
                <header className="flex h-16 shrink-0 items-center gap-3 border-b border-white/5 bg-[#202c33] px-4">
                    {screen !== 'settings' && (
                        <button 
                            onClick={handleSubscreenBack} 
                            title="Back" 
                            className="rounded-full p-2 text-gray-300 hover:bg-white/10"
                        >
                            <ArrowLeftIcon className="h-5 w-5" />
                        </button>
                    )}
                    <div className="min-w-0 flex-1">
                        <h2 className="truncate text-lg font-semibold text-white">{screen === 'business' ? businessTitle : TITLES[screen]}</h2>
                        {screen === 'help' && <p className="text-xs text-gray-400">Account support and security</p>}
                    </div>
                    <button onClick={onClose} title="Close settings" className="rounded-full p-2 text-gray-300 hover:bg-white/10">
                        <XMarkIcon className="h-5 w-5" />
                    </button>
                </header>

                <div className="flex-1 overflow-y-auto bg-[#111b21]">
                    {message && <Notice type={message.type}>{message.text}</Notice>}

                    {screen === 'settings' && (
                        <>
                            <button onClick={() => go('profile')} className="flex w-full items-center gap-4 border-b border-gray-800 px-5 py-5 text-left hover:bg-white/5">
                                <img src={user?.avatar} alt="" className="h-16 w-16 rounded-full object-cover" />
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                        <h3 className="truncate text-lg font-semibold text-white">{user?.username}</h3>
                                        {user?.isVerified && <CheckBadgeIcon className="h-5 w-5 text-[#53bdeb]" />}
                                    </div>
                                    {user?.platformId && (
                                        <p className="text-xs font-medium text-violet-400">@{user.platformId}</p>
                                    )}
                                    <p className="truncate text-sm text-gray-400">{user?.bio || 'Hey there! I am using Ducor.'}</p>
                                </div>
                                <ChevronRightIcon className="h-5 w-5 text-gray-500" />
                            </button>
                            <SettingsGroup>
                                <SettingsRow icon={<SparklesIcon className="text-[#25d366]" />} title="App Feature Guide & Tour" subtitle="Interactive UI & Settings Tour — Learn every feature" onClick={() => go('guide')} />
                                <SettingsRow icon={<SparklesIcon />} title="Ducor Premium" subtitle={getPremiumTier(user) > 0 ? `Active — ${['', 'Basic', 'Medium', 'Max'][getPremiumTier(user)]} plan features` : 'Invite 7 verified users to unlock every creator feature'} onClick={openPremium} />
                                <SettingsRow icon={<span className="text-xl">文</span>} title="App language" subtitle={INDIAN_LANGUAGES.find(item => item[0] === appLanguage)?.[1] || 'English'} onClick={() => go('language')} />
                                <SettingsRow icon={<KeyIcon />} title="Account" subtitle="Password, security and account controls" onClick={() => go('account')} />
                                <SettingsRow icon={<LockClosedIcon />} title="Privacy" subtitle="Story, profile photo, last seen and online visibility" onClick={() => go('privacy')} />
                                <SettingsRow icon={<ChatBubbleBottomCenterTextIcon />} title="Chats" subtitle="Appearance, media, privacy, sounds and message behaviour" onClick={() => go('chats')} />
                                <SettingsRow icon={<FilmIcon />} title="Reels" subtitle="Feed, autoplay, sound and data usage" onClick={() => go('reels')} />
                                <SettingsRow icon={<UserCircleIcon />} title="Social" subtitle="Default feed and video playback" onClick={() => go('social')} />
                                <SettingsRow icon={<BellIcon />} title="Notifications" subtitle="Messages, calls and desktop alerts" onClick={() => go('notifications')} />
                                <SettingsRow icon={<ComputerDesktopIcon />} title="Storage and data" subtitle="Auto-download and data saver" onClick={() => go('storage')} />
                                <SettingsRow icon={<ChartBarIcon />} title="Your Activity" subtitle="Likes, comments, blocked accounts" onClick={() => { go('activity'); fetchActivity(); }} />
                            </SettingsGroup>
                            <SectionLabel>Business tools</SectionLabel>
                            <SettingsGroup>
                                <SettingsRow icon={<UserCircleIcon />} title="Business profile" subtitle="Professional account details" onClick={() => openBusiness('Business profile')} />
                                <SettingsRow icon={<ShoppingBagIcon />} title="Catalog / Products" subtitle="Control catalog visibility" onClick={() => openBusiness('Catalog / Products')} />
                                <SettingsRow icon={<CheckBadgeIcon />} title="Seller setup & hours" subtitle="Register your shop and manage opening time" onClick={() => openBusiness('Seller setup & hours')} />
                                <SettingsRow icon={<ShoppingBagIcon />} title="Orders & delivery" subtitle="Set delivery options and manage orders" onClick={() => openBusiness('Orders & delivery')} />
                                <SettingsRow icon={<ChatBubbleBottomCenterTextIcon />} title="Auto reply / Chatbot" subtitle="Welcome and away messages" onClick={() => openBusiness('Auto reply / Chatbot')} />
                                <SettingsRow icon={<ChartBarIcon />} title="Analytics dashboard" subtitle="Account activity overview" onClick={() => openBusiness('Analytics dashboard')} />
                            </SettingsGroup>
                            <SectionLabel>Help</SectionLabel>
                            <SettingsGroup>
                                <SettingsRow icon={<InformationCircleIcon />} title="About Ducor" subtitle="Features, technology, community and founder" onClick={() => go('about')} />
                                <SettingsRow icon={<QuestionMarkCircleIcon />} title="Help center" subtitle="Password, deletion and support" onClick={() => go('help')} />
                                <SettingsRow icon={<ShieldCheckIcon />} title="Terms and Conditions" subtitle="Open in a new tab" onClick={() => openLegal('/terms')} />
                                <SettingsRow icon={<ShieldCheckIcon />} title="Privacy Policy" subtitle="Open in a new tab" onClick={() => openLegal('/privacy')} />
                            </SettingsGroup>
                            <div className="mx-5 my-6 grid gap-3 sm:grid-cols-2">
                                <button onClick={() => setShowDownloadPopup(true)} className="flex items-center justify-center gap-3 rounded-lg border border-[#00a884]/35 bg-[#00a884]/10 py-3 text-sm font-semibold text-[#53d8b3] transition hover:bg-[#00a884]/20">
                                    <ArrowDownTrayIcon className="h-5 w-5" /> Download Ducor
                                </button>
                                <button onClick={onLogout} className="flex items-center justify-center gap-3 rounded-lg border border-red-500/25 py-3 text-sm font-semibold text-red-400 transition hover:bg-red-500/10">
                                <ArrowRightOnRectangleIcon className="h-5 w-5" /> Log out
                                </button>
                            </div>
                        </>
                    )}

                    {screen === 'profile' && (
                        <SettingsForm onSubmit={submitProfile}>
                            <Hero icon={<UserCircleIcon />} title="Edit your profile" text="Keep your public profile accurate and professional." />
                            <AvatarCreator token={token} onCreated={updated => { onUserUpdate?.(updated); setMessage({ type: 'success', text: 'Your new avatar is live.' }); }} />
                            <Field label="Username" value={profile.username} onChange={value => setProfile({ ...profile, username: value })} required />
                            <div>
                                <label className="block">
                                    <span className="mb-2 block text-sm font-medium text-gray-200">Platform Handle (@ID)</span>
                                    <div className="relative">
                                        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 font-semibold">@</span>
                                        <input
                                            type="text"
                                            value={profile.platformId}
                                            onChange={e => setProfile({ ...profile, platformId: e.target.value.replace(/[^a-z0-9_]/gi, '').toLowerCase().slice(0, 30) })}
                                            placeholder="yourhandle"
                                            className="w-full rounded-lg border border-gray-700 bg-[#202c33] py-3 pl-7 pr-4 text-sm text-white outline-none placeholder:text-gray-600 focus:border-violet-500"
                                        />
                                    </div>
                                    <p className="mt-1 text-xs text-gray-500">3–30 chars, letters/numbers/underscores. Others can find you with @handle.</p>
                                </label>
                            </div>
                            <Field label="Bio" value={profile.bio} onChange={value => setProfile({ ...profile, bio: value })} />
                            <Field label="University / College" value={profile.college} onChange={value => setProfile({ ...profile, college: value })} placeholder="e.g. Delhi University, IIT Bombay, Amity..." />
                            <Field label="Location / City" value={profile.location} onChange={value => setProfile({ ...profile, location: value })} placeholder="e.g. New Delhi, Mumbai, Bengaluru..." />
                            <Field label="Website" value={profile.websiteUrl} onChange={value => setProfile({ ...profile, websiteUrl: value })} placeholder="https://example.com" />
                            <label className="block"><span className="mb-2 block text-sm font-medium text-gray-200">Birthday</span><input type="date" value={profile.birthDate} max={new Date().toISOString().slice(0, 10)} onChange={e => setProfile({ ...profile, birthDate: e.target.value })} className="w-full rounded-lg border border-gray-700 bg-[#202c33] px-4 py-3 text-sm text-white outline-none focus:border-violet-500" /><p className="mt-1 text-xs text-gray-500">Your exact birth date stays private. Contacts only see a reminder on your birthday.</p></label>
                            <div>
                                <label className="block">
                                    <span className="mb-2 block text-sm font-medium text-gray-200">Gender <span className="text-xs text-gray-500">(AI will adopt opposite gender persona)</span></span>
                                    <select
                                        value={profile.gender}
                                        onChange={e => setProfile({ ...profile, gender: e.target.value })}
                                        className="w-full rounded-lg border border-gray-700 bg-[#202c33] py-3 px-4 text-sm text-white outline-none focus:border-violet-500"
                                    >
                                        <option value="">Prefer not to say</option>
                                        <option value="male">Male (AI will be female — Aria ✨)</option>
                                        <option value="female">Female (AI will be male — Arjun 😎)</option>
                                    </select>
                                </label>
                            </div>
                            <PrimaryButton busy={busy}>Save profile</PrimaryButton>
                        </SettingsForm>
                    )}

                    {screen === 'premium' && <div className="space-y-4 p-5"><div className="rounded-3xl border border-violet-400/30 bg-gradient-to-br from-violet-500/20 to-blue-500/10 p-6"><div className="flex items-center gap-3"><SparklesIcon className="h-9 w-9 text-violet-300" /><div><h3 className="text-xl font-black text-white">Premium creator tools</h3><p className={`text-sm font-bold ${user?.isPremium || referralStatus?.isPremium ? 'text-emerald-300' : 'text-amber-300'}`}>{getPremiumTier(user) > 0 || referralStatus?.isPremium ? `Active — ${['', 'Basic', 'Medium', 'Max'][getPremiumTier(user) || 3]} plan` : `${referralStatus?.verifiedReferrals || 0} of 7 verified referrals`}</p></div></div>{!user?.isPremium && referralStatus && <><div className="mt-5 h-3 overflow-hidden rounded-full bg-black/30"><div className="h-full rounded-full bg-gradient-to-r from-violet-400 to-blue-400" style={{ width: `${Math.min(100, referralStatus.verifiedReferrals / 7 * 100)}%` }} /></div><div className="mt-4 rounded-2xl bg-black/25 p-4"><p className="text-xs font-bold uppercase tracking-wider text-gray-400">Your coupon</p><div className="mt-2 flex gap-2"><code className="flex-1 rounded-xl bg-black/40 px-4 py-3 text-lg font-black tracking-widest text-white">{referralStatus.referralCode}</code><button onClick={() => navigator.clipboard?.writeText(referralStatus.referralCode)} className="rounded-xl bg-white px-4 text-sm font-black text-black">Copy</button></div><p className="mt-2 text-xs text-gray-400">Share this coupon. Premium unlocks automatically after 7 referred accounts verify their email.</p></div></>}<div className="mt-6 grid gap-3 sm:grid-cols-2">{(((premiumCheckoutConfig?.premiumPlans || []).find(plan => plan.code === selectedPremiumPlan)?.features) || []).map(feature => <div key={feature} className="flex items-center gap-2 rounded-xl bg-black/20 p-3 text-sm font-semibold text-white"><span className="text-emerald-400">✓</span>{feature}</div>)}</div></div>{!user?.isPremium && <div className="rounded-2xl border border-white/10 bg-[#182229] p-4"><p className="text-sm font-bold text-white">Have a friend’s coupon?</p><div className="mt-3 flex gap-2"><input value={referralInput} onChange={e => setReferralInput(e.target.value.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 16))} placeholder="Enter coupon" className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/25 px-3 py-2 uppercase text-white outline-none focus:border-violet-400" /><button onClick={applyReferral} disabled={busy || !referralInput} className="rounded-xl bg-violet-500 px-4 text-sm font-black text-white disabled:opacity-50">Apply</button></div><p className="mt-2 text-xs text-gray-500">A coupon can be linked once during your account’s first 7 days.</p></div>}</div>}

                    {screen === 'premium' && premiumSubscription && <section className="mx-5 mb-5 rounded-2xl border border-white/10 bg-white/5 p-4 text-sm text-gray-200">
                        <div className="flex flex-wrap items-center justify-between gap-3"><span>UPI AutoPay: <strong className="capitalize">{premiumSubscription.status}</strong>{premiumSubscription.currentPeriodEnd ? ` · through ${new Date(premiumSubscription.currentPeriodEnd).toLocaleDateString()}` : ''}</span>
                            {premiumSubscription.canCancel && <button type="button" disabled={premiumBusy} onClick={cancelPremiumAutopay} className="rounded-lg border border-red-400/30 px-3 py-2 text-xs font-bold text-red-200 disabled:opacity-50">Cancel UPI AutoPay</button>}
                        </div>
                    </section>}
                    {screen === 'premium' && <section className="mx-5 mb-5 rounded-2xl border border-amber-400/20 bg-amber-400/5 p-4"><label className="flex items-start gap-3"><input type="checkbox" className="mt-1 accent-amber-400" checked={Boolean(serverUi.socialMonetizePosts)} disabled={getPremiumTier(user) < 3} onChange={event => persistUi({ socialMonetizePosts: event.target.checked })} /><span><span className="block text-sm font-bold text-white">Enable creator earnings by default</span><span className="mt-1 block text-xs leading-5 text-gray-400">Eligible new posts can use creator earnings automatically. Manage this preference here in Settings. Max plan is required.</span></span></label></section>}

                    {screen === 'language' && <div className="p-5"><p className="mb-4 text-sm leading-6 text-gray-400">English is the default. Select an Indian language to translate the complete app interface.</p><div className="grid gap-2 sm:grid-cols-2">{INDIAN_LANGUAGES.map(([code, name]) => <button key={code} onClick={() => changeLanguage(code)} className={`flex items-center justify-between rounded-xl border px-4 py-3 text-left text-sm font-semibold ${appLanguage === code ? 'border-[#00a884] bg-[#00a884]/15 text-white' : 'border-white/10 bg-white/5 text-gray-200'}`}><span>{name}</span>{appLanguage === code && <span className="text-[#00a884]">✓</span>}</button>)}</div></div>}

                    {screen === 'premium' && !user?.isPremium && <div className="space-y-3 px-5 pb-5">
                        <div className="rounded-2xl border border-violet-400/25 bg-violet-500/10 p-4">
                            <p className="font-black text-white">Choose a Premium plan</p>
                            <p className="mt-1 text-xs leading-5 text-violet-100">Pay once for a billing period, or authorize Razorpay Autopay for recurring renewal. Autopay starts only after you approve the mandate in checkout.</p>
                            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                                {(premiumCheckoutConfig?.premiumPlans || []).map(plan => <button key={plan.code} type="button" onClick={() => setSelectedPremiumPlan(plan.code)} className={`rounded-xl border p-3 text-left ${selectedPremiumPlan === plan.code ? 'border-violet-300 bg-violet-400/20' : 'border-white/10 bg-black/20'}`}>
                                    <span className="block text-xs font-bold text-white">{plan.name}</span><span className="mt-1 block text-sm font-black text-violet-100">₹{plan.amount.toLocaleString('en-IN')}</span>
                                    <span className="text-[10px] text-gray-300">{plan.period === 'yearly' ? 'per year' : 'per month'}</span><span className="mt-2 block text-[10px] leading-4 text-gray-300">{(plan.features || []).slice(0, 2).join(' · ')}</span>
                                </button>)}
                            </div>
                            <div className="mt-4 grid gap-2 sm:grid-cols-2">
                                <button type="button" disabled={premiumBusy || !premiumCheckoutConfig?.enabled || !selectedPremiumPlan} onClick={() => startPremiumCheckout(false)} className="rounded-xl bg-white px-4 py-3 text-sm font-black text-violet-900 disabled:opacity-50">{!premiumCheckoutConfig?.enabled ? 'Checkout unavailable' : premiumBusy ? 'Opening secure checkout…' : `Pay via UPI · ₹${((premiumCheckoutConfig?.premiumPlans || []).find(plan => plan.code === selectedPremiumPlan)?.amount || 0).toLocaleString('en-IN')}`}</button>
                                <button type="button" disabled={premiumBusy || !(premiumCheckoutConfig?.premiumPlans || []).find(plan => plan.code === selectedPremiumPlan)?.autopayEnabled} onClick={() => startPremiumCheckout(true)} className="rounded-xl bg-violet-500 px-4 py-3 text-sm font-black text-white disabled:opacity-50">{(premiumCheckoutConfig?.premiumPlans || []).find(plan => plan.code === selectedPremiumPlan)?.autopayEnabled ? 'Set up UPI AutoPay' : 'UPI AutoPay unavailable for this plan'}</button>
                            </div>
                        </div>
                    </div>}

                    {screen === 'account' && (
                        <>
                            <Hero icon={<ShieldCheckIcon />} title="Account security" text="Manage your sign-in password, sessions, and two-factor authentication." />
                            <SettingsGroup>
                                <SettingsRow icon={<KeyIcon />} title="Change password" subtitle="Verify your current password first" onClick={() => go('password')} />
                                <SettingsRow icon={<TrashIcon />} title="Delete account" subtitle="Permanently remove your account and data" onClick={() => go('delete')} danger />
                            </SettingsGroup>
                            <SectionLabel>Advanced security</SectionLabel>
                            <SettingsGroup>
                                <SettingsRow 
                                    icon={<KeyIcon />} 
                                    title="Two-factor authentication (2FA)" 
                                    subtitle={user?.twoFactorEnabled ? "Enabled via email OTP" : "Password + email OTP, no QR or captcha"}
                                    onClick={user?.twoFactorEnabled ? () => go('twofactor_disable') : () => { setTwoFactorSetupData(null); setTwoFactorPassword(''); go('twofactor_setup'); }}
                                />
                                <SettingsRow 
                                    icon={<ComputerDesktopIcon />} 
                                    title="Active device sessions" 
                                    subtitle="View and manage other logged-in devices" 
                                    onClick={() => { fetchSessions(); go('sessions'); }} 
                                />
                                <SettingsRow
                                    icon={<ShieldCheckIcon />}
                                    title={user?.recoveryKeyEnabled ? 'Replace chat recovery code' : 'Create chat recovery code'}
                                    subtitle="Required to recover encrypted chats after password reset"
                                    onClick={createRecoveryCode}
                                />
                                <InfoRow title="Email verified" text="Your registered email is verified and can be used for account recovery." />
                            </SettingsGroup>
                        </>
                    )}

                    {screen === 'privacy' && (
                        <>
                            <SectionLabel>Profile and story visibility</SectionLabel>
                            <SettingsGroup>
                                <ChoiceRow title="Who can see my profile photo (DP)" value={profilePrivacy} onChange={val => { setProfilePrivacy(val); localStorage.setItem('profile_photo_privacy_mode', val); persistPrivacy({ profilePhotoPrivacy: val, profilePhotoExceptions: profileExceptions }); }} options={[["everyone", "Everyone"], ["contacts", "My Contacts"], ["contacts_except", "Contacts except…"], ["only", "Only share with…"], ["nobody", "Nobody"]]} />
                                {(profilePrivacy === 'contacts_except' || profilePrivacy === 'only') && <AudienceInput value={profileExceptions} onChange={value => { setProfileExceptions(value); localStorage.setItem('profile_privacy_exceptions', value); persistPrivacy({ profilePhotoExceptions: value }); }} mode={profilePrivacy} />}
                                <ChoiceRow title="Who can see my story" value={storyPrivacy} onChange={val => { setStoryPrivacy(val); localStorage.setItem('story_privacy', val); persistPrivacy({ storyPrivacy: val, storyPrivacyExceptions: storyExceptions }); }} options={[["contacts", "My Contacts"], ["contacts_except", "Contacts except…"], ["only", "Only share with…"], ["nobody", "Nobody"]]} />
                                {(storyPrivacy === 'contacts_except' || storyPrivacy === 'only') && <AudienceInput value={storyExceptions} onChange={value => { setStoryExceptions(value); localStorage.setItem('story_privacy_exceptions', value); persistPrivacy({ storyPrivacyExceptions: value }); }} mode={storyPrivacy} />}
                            </SettingsGroup>
                            <SectionLabel>Who can see my personal info</SectionLabel>
                            <SettingsGroup>
                                <SettingsToggle 
                                    icon={<EyeSlashIcon />} 
                                    title="Hide last seen" 
                                    subtitle="Hide your last seen from everyone, with selected profile exceptions"
                                    value={prefs.hideLastSeen}
                                    onClick={() => handleTogglePrivacy('hideLastSeen', !prefs.hideLastSeen)}
                                />
                                {prefs.hideLastSeen && <AudienceInput value={lastSeenExceptions} mode="only" onChange={value => { setLastSeenExceptions(value); persistPrivacy({ lastSeenExceptions: value }); }} />}
                                <SettingsToggle 
                                    icon={<EyeSlashIcon />} 
                                    title="Hide online status" 
                                    subtitle="Your online badge will not be shown to others" 
                                    value={prefs.hideOnlineStatus}
                                    onClick={() => handleTogglePrivacy('hideOnlineStatus', !prefs.hideOnlineStatus)}
                                />
                                <SettingsToggle 
                                    icon={<ShieldCheckIcon />} 
                                    title="Read receipts (Blue tick)" 
                                    subtitle="Send and receive read confirmation checkmarks" 
                                    value={prefs.readReceipts}
                                    onClick={() => handleTogglePrivacy('readReceipts', !prefs.readReceipts)}
                                />
                            </SettingsGroup>
                            
                            <SectionLabel>Phone number visibility</SectionLabel>
                            <SettingsGroup>
                                <ChoiceRow
                                    title="Who can see my phone number"
                                    value={phonePrivacy}
                                    onChange={async (val) => {
                                        const previous = phonePrivacy;
                                        setPhonePrivacy(val);
                                        try {
                                            const res = await axios.put('/api/user/privacy', { phoneNumberPrivacy: val }, { headers: { Authorization: `Bearer ${token}` } });
                                            onUserUpdate?.(res.data);
                                        } catch (err) { setPhonePrivacy(previous); setMessage({ type: 'error', text: err.response?.data?.error || 'Phone privacy could not be saved.' }); }
                                    }}
                                    options={[["nobody", "Nobody (username only)"], ["contacts", "My Contacts"], ["everyone", "Everyone"]]}
                                />
                                <InfoRow title="Groups stay private" text="Your phone number is never displayed in group member lists. Members see only your username and unique Ducor ID." />
                                <SettingsRow icon={<ShieldCheckIcon />} title="Read Privacy Policy" subtitle="Scrollable details about your data and privacy controls" onClick={() => window.open('/privacy', '_blank', 'noopener,noreferrer')} />
                            </SettingsGroup>
                            
                            <SectionLabel>Security</SectionLabel>
                            <SettingsGroup>
                                <SettingsToggle icon={<LockClosedIcon />} title="App lock" subtitle="Require a 4–6 digit PIN when this browser opens" value={prefs.appLock} onClick={toggleAppLock} />
                                <SettingsToggle icon={<ChatBubbleBottomCenterTextIcon />} title="Lock chat area" subtitle="Keep chats behind your PIN while Social and Reels stay available" value={prefs.chatAreaLock} onClick={toggleChatAreaLock} />
                                <SettingsToggle icon={<ShieldCheckIcon />} title="Spam detection" subtitle="Warn about suspicious links and repeated unknown messages" value={prefs.spamDetection} onClick={() => togglePref('spamDetection', 'spam_detection')} />
                                <InfoRow title="End-to-end encryption" text="Messages and calls are secured between participants using RSA-256 and AES-GCM envelopes." />
                                <InfoRow title="Blocked contacts" text="Block or unblock a user from that contact's chat info." />
                            </SettingsGroup>
                        </>
                    )}

                    {screen === 'sessions' && (
                        <div className="p-5 space-y-4">
                            <Hero icon={<ComputerDesktopIcon />} title="Active Sessions" text="These devices are currently logged in to your account. You can log out of any session to revoke its access." />
                            <div className="space-y-3">
                                {sessionsList.map(s => (
                                    <div key={s.id} className="flex items-center justify-between rounded-xl border border-gray-800 bg-[#111b21] p-4">
                                        <div className="min-w-0 flex-1">
                                            <p className="text-sm font-semibold text-white truncate">{s.userAgent || 'Unknown Device'}</p>
                                            <p className="mt-1 text-xs text-gray-500">IP: {s.ipAddress || 'Unknown'} • Logged in: {timeAgo(s.createdAt)}</p>
                                            {s.isCurrent && (
                                                <span className="mt-2 inline-block rounded-md bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400 border border-emerald-500/20">
                                                    Current Device
                                                </span>
                                            )}
                                        </div>
                                        {!s.isCurrent && (
                                            <button 
                                                onClick={() => handleRevokeSession(s.id)}
                                                className="ml-4 rounded-lg bg-red-500/10 hover:bg-red-500/20 p-2 text-red-400 border border-red-500/20 active:scale-[0.98] transition-all"
                                                title="Revoke access"
                                            >
                                                <TrashIcon className="h-5 w-5" />
                                            </button>
                                        )}
                                    </div>
                                ))}
                                {sessionsList.length === 0 && (
                                    <p className="text-center text-sm text-gray-500 py-10">No active sessions found.</p>
                                )}
                            </div>
                        </div>
                    )}

                    {screen === 'twofactor_setup' && (
                        <SettingsForm onSubmit={twoFactorSetupData ? handleEnable2FA : handleSetup2FA}>
                            <Hero icon={<ShieldCheckIcon />} title="Email OTP two-factor security" text="No QR code or captcha. Confirm your password, then verify the code sent to your registered email. New devices can open the same chats after verification." />
                            {!twoFactorSetupData ? (
                                <Field label="Confirm Password" type="password" placeholder="Enter your account password" value={twoFactorPassword} onChange={setTwoFactorPassword} required />
                            ) : (
                                <>
                                    <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4 text-sm text-emerald-200">
                                        Code sent to {twoFactorSetupData.maskedEmail}. It expires according to your email security provider's policy.
                                    </div>
                                    <Field label="6-Digit Email Verification Code" placeholder="000000" maxLength={6} value={twoFactorCode} onChange={value => setTwoFactorCode(value.replace(/\D/g, '').slice(0, 6))} required />
                                </>
                            )}
                            <PrimaryButton busy={busy}>{twoFactorSetupData ? 'Verify and Enable 2FA' : 'Send email code'}</PrimaryButton>
                        </SettingsForm>
                    )}

                    {screen === 'twofactor_disable' && (
                        <SettingsForm onSubmit={handleDisable2FA}>
                            <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-5">
                                <ExclamationTriangleIcon className="mb-3 h-8 w-8 text-red-400" />
                                <h3 className="font-semibold text-white">Disable Two-factor Authentication</h3>
                                <p className="mt-2 text-sm leading-6 text-gray-300">This will lower your account security. You will no longer be asked for a verification code when signing in on new devices.</p>
                            </div>
                            <Field 
                                label="Confirm Password" 
                                type="password" 
                                placeholder="Enter password to confirm" 
                                value={twoFactorDisablePassword} 
                                onChange={setTwoFactorDisablePassword} 
                                required 
                            />
                            <button 
                                type="submit" 
                                disabled={busy || !twoFactorDisablePassword} 
                                className="w-full rounded-lg bg-red-500 px-4 py-3 text-sm font-semibold text-white hover:bg-red-600 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                            >
                                {busy ? 'Disabling 2FA...' : 'Disable 2FA'}
                            </button>
                        </SettingsForm>
                    )}

                    {screen === 'chats' && (
                        <>
                            <SectionLabel>AI communication assistant</SectionLabel>
                            <SettingsGroup>
                                <SettingsToggle icon={<SparklesIcon />} title="Show Smart Space in composer menu" subtitle="Adds a shortcut to the chat attachment menu" value={smartSpaceButtonEnabled} onClick={() => onSmartSpaceButtonChange?.(!smartSpaceButtonEnabled)} />
                            </SettingsGroup>
                            <SectionLabel>Display</SectionLabel>
                            <SettingsGroup>
                                <ChoiceRow title="App theme" value={theme} onChange={val => { onThemeChange?.(val); persistUi({ theme: val }); }} options={[['light', 'Light'], ['dark', 'Dark'], ['midnight', 'Midnight'], ['business', 'Business']]} />
                                <ChoiceRow title="Default chat wallpaper" value={wallpaper} onChange={val => { onWallpaperChange?.(val); persistUi({ wallpaper: val }); }} options={[['white', 'Cloud'], ['gradient', 'Midnight'], ['dots', 'Night dots'], ['emerald', 'Emerald'], ['sunset', 'Sunset'], ['ocean', 'Ocean'], ['lavender', 'Lavender'], ['rose', 'Rose'], ['sand', 'Warm sand'], ['aurora', 'Aurora'], ['custom', 'My picture']]} />
                                <ChoiceRow title="Font size" value={fontSize} onChange={val => { setFontSize(val); localStorage.setItem('chat_font_size', val); persistUi({ fontSize: val }); }} options={[['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']]} />
                                <ChoiceRow title="Chat font" value={customFont} onChange={val => { setCustomFont(val); localStorage.setItem('chat_custom_font', val); persistUi({ customFont: val }); }} options={[['system', 'System'], ['rounded', 'Rounded'], ['serif', 'Classic Serif'], ['mono', 'Mono']]} />
                                <SettingsToggle icon={<FilmIcon />} title="Animated theme" subtitle="Subtle moving wallpaper effects" value={prefs.animatedTheme} onClick={() => togglePref('animatedTheme', 'animated_theme')} />
                                <SettingsToggle icon={<EyeSlashIcon />} title="Snap Mode by default" subtitle="New contact chats use a 10-minute timer and restrict saving/forwarding" value={prefs.snapModeDefault} onClick={() => togglePref('snapModeDefault', 'snap_mode_default')} />
                                <SettingsToggle icon={<ShieldCheckIcon />} title="Spam link detection" subtitle="Warn before sending suspicious links or repeated spam" value={prefs.spamDetection} onClick={() => togglePref('spamDetection', 'spam_detection')} />
                                <SettingsToggle icon={<EyeSlashIcon />} title="Incognito keyboard" subtitle="Ask supported keyboards not to learn what you type" value={prefs.incognitoKeyboard} onClick={() => togglePref('incognitoKeyboard', 'incognito_keyboard')} />
                            </SettingsGroup>
                            <label className="mx-5 mt-4 flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-[#00a884]/50 bg-[#00a884]/10 p-4 text-sm font-semibold text-white"><PhotoIcon className="h-6 w-6 text-[#00a884]" /><span><span className="block">Upload custom wallpaper</span><span className="block text-xs font-normal text-gray-400">JPG, PNG or a downloaded picture, up to 12 MB</span></span><input type="file" accept="image/*" hidden onChange={event => uploadCustomWallpaper(event.target.files?.[0])} /></label>
                            <SectionLabel>Chat media and alerts</SectionLabel>
                            <SettingsGroup>
                                <SettingsRow icon={<BellIcon />} title="Message and call notifications" subtitle="Sounds, desktop alerts and personal notification sound" onClick={() => go('notifications')} />
                                <SettingsRow icon={<ComputerDesktopIcon />} title="Media and storage" subtitle="Auto-download, data saver and HD uploads" onClick={() => go('storage')} />
                            </SettingsGroup>
                            <div className="mx-5 mt-4 rounded-xl border border-gray-800 bg-[#202c33] p-4">
                                <label className="text-sm font-medium text-white">Sent bubble colour</label>
                                <div className="mt-3 flex items-center gap-3">
                                    <input type="color" value={bubbleColor} onChange={e => { setBubbleColor(e.target.value); localStorage.setItem('chat_bubble_color', e.target.value); window.dispatchEvent(new Event('cheetchat-colour-updated')); persistUi({ bubbleColor: e.target.value }); }} className="h-10 w-14 rounded border-0 bg-transparent" />
                                    <span className="text-xs text-gray-400">New messages pop colourfully, then settle into this colour.</span>
                                </div>
                            </div>
                            <div className="m-5 h-44 overflow-hidden rounded-xl border border-gray-700 bg-[#0b141a] bg-cover bg-center bg-no-repeat p-3" style={wallpaper === 'custom' ? { backgroundImage: `url("${localStorage.getItem('custom_chat_wallpaper') || ''}")` } : undefined}><div className="ml-auto mt-5 max-w-[70%] rounded-lg rounded-tr-none bg-[#d9fdd3] px-3 py-2 text-sm text-[#111b21] shadow">Wallpaper preview <span className="ml-2 text-[10px] text-gray-500">10:30</span></div></div>
                        </>
                    )}

                    {screen === 'reels' && (
                        <>
                            <SectionLabel>Feed</SectionLabel>
                            <SettingsGroup>
                                <ChoiceRow title="Open Reels on" value={reelsDefaultFeed} onChange={val => choosePreference(setReelsDefaultFeed, 'reels_default_feed', 'reelsDefaultFeed', val)} options={[["foryou", "For You"], ["following", "Following"], ["custom", "My Feed"]]} />
                            </SettingsGroup>
                            <SectionLabel>Playback</SectionLabel>
                            <SettingsGroup>
                                <SettingsToggle icon={<FilmIcon />} title="Autoplay reels" subtitle="Play the visible reel automatically" value={prefs.reelsAutoplay} onClick={() => togglePref('reelsAutoplay', 'reels_autoplay')} />
                                <SettingsToggle icon={<BellIcon />} title="Start reels muted" subtitle="Keep reel video and attached music muted until you tap" value={prefs.reelsMuted} onClick={() => togglePref('reelsMuted', 'reels_muted')} />
                                <SettingsToggle icon={<ChartBarIcon />} title="Reels data saver" subtitle="Load video metadata first and reduce background downloading" value={prefs.reelsDataSaver} onClick={() => togglePref('reelsDataSaver', 'reels_data_saver')} />
                            </SettingsGroup>
                            <InfoRow title="Content safety" text="Every uploaded reel is checked server-side and explicit adult content scoring 90% or higher is blocked." />
                        </>
                    )}

                    {screen === 'social' && (
                        <>
                            <SectionLabel>Feed</SectionLabel>
                            <SettingsGroup>
                                <ChoiceRow title="Open Social on" value={socialDefaultFeed} onChange={val => { setSocialDefaultFeed(val); localStorage.setItem(`social_default_feed_${user?.id || 'default'}`, val); persistUi({ socialDefaultFeed: val }); }} options={[["for-you", "For You"], ["following", "Following"], ["community", "Community"]]} />
                            </SettingsGroup>
                            <SectionLabel>Videos</SectionLabel>
                            <SettingsGroup>
                                <SettingsToggle icon={<FilmIcon />} title="Autoplay social videos" subtitle="Start post videos automatically when the feed opens" value={prefs.socialAutoplayVideos} onClick={() => togglePref('socialAutoplayVideos', 'social_autoplay_videos')} />
                                <SettingsToggle icon={<BellIcon />} title="Start social videos muted" subtitle="Video sound stays off until you enable it in the player" value={prefs.socialMutedVideos} onClick={() => togglePref('socialMutedVideos', 'social_muted_videos')} />
                            </SettingsGroup>
                            <InfoRow title="Content safety" text="Social photo and video uploads are checked before publishing; explicit adult content scoring 90% or higher is rejected." />
                        </>
                    )}

                    {screen === 'notifications' && (
                        <>
                            <SettingsGroup>
                                <SettingsToggle icon={<BellIcon />} title="Message sounds" subtitle="Play sounds for new messages" value={prefs.messageSounds} onClick={() => togglePref('messageSounds', 'message_sounds')} />
                                <SettingsToggle icon={<ComputerDesktopIcon />} title="Desktop alerts" subtitle="Show notifications while using the app" value={prefs.desktopAlerts} onClick={() => togglePref('desktopAlerts', 'desktop_alerts')} />
                                <SettingsToggle icon={<BellIcon />} title="Call sounds" subtitle="Play a ringtone for incoming calls" value={prefs.callSounds} onClick={() => togglePref('callSounds', 'call_sounds')} />
                            </SettingsGroup>

                            {/* Special Message Sound / Song Upload */}
                            <div className="m-5 rounded-2xl border border-gray-800 bg-[#202c33] p-4 space-y-3">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <BellIcon className="h-5 w-5 text-emerald-400" />
                                        <span className="text-sm font-semibold text-white">Special Message Sound / Song</span>
                                    </div>
                                    {globalMsgSound.hasCustomAudio ? (
                                        <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                                            Custom Song Active
                                        </span>
                                    ) : (
                                        <span className="rounded-full bg-gray-700/50 px-2.5 py-0.5 text-[11px] text-gray-300">
                                            Preset Sound
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs text-gray-400">
                                    Choose an inbuilt alert tone or upload any MP3/music song from your device to play whenever a new message arrives.
                                </p>

                                {globalMsgSound.hasCustomAudio && (
                                    <div className="flex items-center justify-between rounded-xl bg-black/30 px-3 py-2 text-xs text-gray-300 border border-emerald-500/20">
                                        <span className="truncate pr-2 font-medium text-emerald-300">
                                            🎵 {globalMsgSound.fileName || 'Custom message song'}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => handleRemoveGlobalSong('msg')}
                                            className="text-gray-400 hover:text-rose-400 p-1 transition"
                                            title="Remove custom song"
                                        >
                                            <TrashIcon className="h-4 w-4" />
                                        </button>
                                    </div>
                                )}

                                <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2 pt-1">
                                    <select
                                        value={globalMsgSound.hasCustomAudio ? 'custom' : globalMsgSound.presetId}
                                        onChange={(e) => {
                                            if (e.target.value !== 'custom') {
                                                stopSoundPreview();
                                                setGlobalSoundPreset('msg', e.target.value);
                                                setGlobalMsgSound(getGlobalSoundSetting('msg'));
                                                previewSound('msg', e.target.value, null);
                                            }
                                        }}
                                        className="rounded-xl border border-gray-700 bg-[#111b21] px-3 py-2.5 text-xs text-white outline-none focus:border-emerald-500"
                                    >
                                        {MESSAGE_SOUND_PRESETS.map((p) => (
                                            <option key={p.id} value={p.id}>{p.name} ({p.duration})</option>
                                        ))}
                                        {globalMsgSound.hasCustomAudio && (
                                            <option value="custom">★ Custom Song: {globalMsgSound.fileName}</option>
                                        )}
                                    </select>

                                    <button
                                        type="button"
                                        onClick={() => handlePreviewGlobalSound('msg')}
                                        className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold transition ${
                                            soundPreviewType === 'msg'
                                                ? 'bg-emerald-500 text-black shadow-lg shadow-emerald-500/20'
                                                : 'bg-white/10 hover:bg-white/15 text-white'
                                        }`}
                                    >
                                        {soundPreviewType === 'msg' ? '⏹ Stop' : '▶ Test'}
                                    </button>

                                    <label className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-emerald-600/20 transition active:scale-95">
                                        <span>📁 Upload Song</span>
                                        <input
                                            type="file"
                                            accept="audio/*"
                                            className="hidden"
                                            onChange={(e) => handleUploadGlobalSong('msg', e.target.files?.[0])}
                                        />
                                    </label>
                                </div>
                            </div>

                            {/* Call Ringtone Song Upload */}
                            <div className="m-5 rounded-2xl border border-gray-800 bg-[#202c33] p-4 space-y-3">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <span className="text-lg">🎶</span>
                                        <span className="text-sm font-semibold text-white">Call Ringtone (Custom Song)</span>
                                    </div>
                                    {globalCallSound.hasCustomAudio ? (
                                        <span className="rounded-full bg-cyan-500/20 px-2.5 py-0.5 text-[11px] font-bold text-cyan-300">
                                            Custom Song Active
                                        </span>
                                    ) : (
                                        <span className="rounded-full bg-gray-700/50 px-2.5 py-0.5 text-[11px] text-gray-300">
                                            Preset Ringtone
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs text-gray-400">
                                    Upload your favorite music track or song directly from your phone/gallery to ring during incoming voice and video calls.
                                </p>

                                {globalCallSound.hasCustomAudio && (
                                    <div className="flex items-center justify-between rounded-xl bg-black/30 px-3 py-2 text-xs text-gray-300 border border-cyan-500/20">
                                        <span className="truncate pr-2 font-medium text-cyan-300">
                                            🎶 {globalCallSound.fileName || 'Custom call ringtone song'}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => handleRemoveGlobalSong('call')}
                                            className="text-gray-400 hover:text-rose-400 p-1 transition"
                                            title="Remove custom song"
                                        >
                                            <TrashIcon className="h-4 w-4" />
                                        </button>
                                    </div>
                                )}

                                <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2 pt-1">
                                    <select
                                        value={globalCallSound.hasCustomAudio ? 'custom' : globalCallSound.presetId}
                                        onChange={(e) => {
                                            if (e.target.value !== 'custom') {
                                                stopSoundPreview();
                                                setGlobalSoundPreset('call', e.target.value);
                                                setGlobalCallSound(getGlobalSoundSetting('call'));
                                                previewSound('call', e.target.value, null);
                                            }
                                        }}
                                        className="rounded-xl border border-gray-700 bg-[#111b21] px-3 py-2.5 text-xs text-white outline-none focus:border-cyan-500"
                                    >
                                        {CALL_RINGTONE_PRESETS.map((p) => (
                                            <option key={p.id} value={p.id}>{p.name} ({p.tempo})</option>
                                        ))}
                                        {globalCallSound.hasCustomAudio && (
                                            <option value="custom">★ Custom Song: {globalCallSound.fileName}</option>
                                        )}
                                    </select>

                                    <button
                                        type="button"
                                        onClick={() => handlePreviewGlobalSound('call')}
                                        className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold transition ${
                                            soundPreviewType === 'call'
                                                ? 'bg-cyan-500 text-black shadow-lg shadow-cyan-500/20'
                                                : 'bg-white/10 hover:bg-white/15 text-white'
                                        }`}
                                    >
                                        {soundPreviewType === 'call' ? '⏹ Stop' : '▶ Play Ringtone'}
                                    </button>

                                    <label className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-cyan-600/20 transition active:scale-95">
                                        <span>📁 Upload Ringtone Song</span>
                                        <input
                                            type="file"
                                            accept="audio/*"
                                            className="hidden"
                                            onChange={(e) => handleUploadGlobalSong('call', e.target.files?.[0])}
                                        />
                                    </label>
                                </div>
                            </div>
                        </>
                    )}

                    {screen === 'storage' && (
                        <>
                            <Hero icon={<ComputerDesktopIcon />} title="Storage and network" text="Choose how Ducor uses bandwidth on this device." />
                            <SettingsGroup>
                                <SettingsToggle icon={<ComputerDesktopIcon />} title="Media auto-download" subtitle="Automatically download received media" value={prefs.mediaAutoDownload} onClick={() => togglePref('mediaAutoDownload', 'media_auto_download')} />
                                <SettingsToggle icon={<ChartBarIcon />} title="Data saver" subtitle="Reduce media quality on limited networks" value={prefs.dataSaver} onClick={() => togglePref('dataSaver', 'data_saver')} />
                                <SettingsToggle icon={<PhotoIcon />} title="HD media" subtitle="Send original-quality images and videos with lighter compression" value={prefs.hdMedia} onClick={() => togglePref('hdMedia', 'hd_media')} />
                            </SettingsGroup>
                        </>
                    )}

                    {screen === 'business' && (
                        <>
                            <Hero icon={<ChartBarIcon />} title={businessTitle} text="Server-backed business tools sync across all your logged-in devices." />
                            {businessTitle === 'Business profile' && (
                                <SettingsForm onSubmit={saveBusinessProfile}>
                                    <Field label="Business name" value={businessData.profile.businessName} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, businessName: value } }))} required />
                                    <Field label="Category" value={businessData.profile.category} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, category: value } }))} placeholder="Retail, Services, Restaurant…" />
                                    <Field label="Description" value={businessData.profile.description} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, description: value } }))} />
                                    <Field label="Business address" value={businessData.profile.address} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, address: value } }))} />
                                    <Field label="Support email" type="email" value={businessData.profile.supportEmail} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, supportEmail: value } }))} />
                                    <Field label="Support phone" value={businessData.profile.supportPhone} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, supportPhone: value } }))} />
                                    <Field label="Website" value={businessData.profile.websiteUrl} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, websiteUrl: value } }))} />
                                    <Field label="Opening hours" value={businessData.profile.openingHours} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, openingHours: value } }))} placeholder="Mon–Sat, 9:00 AM–7:00 PM" />
                                    <SettingsToggle icon={<ShoppingBagIcon />} title="List my shop in Shopping" subtitle="Let customers discover your shop and catalog" value={businessData.profile.marketplaceEnabled} onClick={() => setBusinessData(current => ({ ...current, profile: { ...current.profile, marketplaceEnabled: !current.profile.marketplaceEnabled, catalogVisible: true } }))} />
                                    <SettingsToggle icon={<EyeSlashIcon />} title="Show catalog on my profile" subtitle="Display products on your business profile" value={businessData.profile.catalogVisible} onClick={() => setBusinessData(current => ({ ...current, profile: { ...current.profile, catalogVisible: !current.profile.catalogVisible } }))} />
                                    <PrimaryButton busy={busy}>Save business profile</PrimaryButton>
                                </SettingsForm>
                            )}
                            {businessTitle === 'Catalog / Products' && (
                                <div className="space-y-5 p-5">
                                    <form onSubmit={addCatalogProduct} className="space-y-3 rounded-xl border border-gray-800 bg-[#182329] p-4">
                                        <h3 className="font-semibold text-white">Add catalog product</h3>
                                        <Field label="Product or project name" value={newProduct.name} onChange={value => setNewProduct({ ...newProduct, name: value })} required />
                                        <Field label="Product or project description" value={newProduct.description} onChange={value => setNewProduct({ ...newProduct, description: value })} />
                                        <Field label="Price (₹)" type="number" value={newProduct.price} onChange={value => setNewProduct({ ...newProduct, price: value })} required />
                                        <Field label="Affiliate commission (%)" type="number" value={newProduct.affiliateCommissionPercent} onChange={value => setNewProduct({ ...newProduct, affiliateCommissionPercent: value })} />
                                        <Field label="Product image URL" value={newProduct.imageUrl} onChange={value => setNewProduct({ ...newProduct, imageUrl: value })} placeholder="https://…" />
                                        <SettingsToggle icon={<ShoppingBagIcon />} title="In stock" subtitle="Customers can see availability" value={newProduct.inStock} onClick={() => setNewProduct({ ...newProduct, inStock: !newProduct.inStock })} />
                                        <PrimaryButton busy={busy}>Add product</PrimaryButton>
                                    </form>
                                    <div className="space-y-3">
                                        {businessData.products.map(product => (
                                            <div key={product.id} className="flex items-center gap-3 rounded-xl border border-gray-800 bg-[#182329] p-3">
                                                {product.imageUrl ? <img src={product.imageUrl} alt="" className="h-14 w-14 rounded-lg object-cover" /> : <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-emerald-500/10"><ShoppingBagIcon className="h-6 w-6 text-emerald-400" /></div>}
                                                <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-white">{product.name}</p><p className="text-xs text-emerald-400">₹{Number(product.price).toFixed(2)} · {product.inStock ? 'In stock' : 'Out of stock'}</p><p className="truncate text-xs text-gray-500">{product.description}</p><p className="text-[11px] text-violet-300">Affiliate share: {(Number(product.affiliateCommissionBps || 0) / 100).toFixed(2)}%</p>{editingPriceId === product.id ? <div className="mt-2 flex items-center gap-2"><input aria-label={`New price for ${product.name}`} type="number" min="0" step="0.01" value={editingPrice} onChange={event => setEditingPrice(event.target.value)} className="w-28 rounded-lg border border-gray-700 bg-[#202c33] px-2 py-1.5 text-xs text-white" /><button type="button" disabled={busy} onClick={() => saveCatalogPrice(product.id)} className="rounded-lg bg-emerald-500 px-2.5 py-1.5 text-xs font-bold text-black disabled:opacity-50">Save price</button><button type="button" onClick={() => setEditingPriceId(null)} className="px-1 text-xs text-gray-400">Cancel</button></div> : <button type="button" onClick={() => { setEditingPriceId(product.id); setEditingPrice(String(product.price)); }} className="mt-1 text-xs font-semibold text-emerald-300 hover:underline">Change price</button>}</div>
                                                <button onClick={() => deleteCatalogProduct(product.id)} type="button" className="rounded-lg p-2 text-red-400 hover:bg-red-500/10"><TrashIcon className="h-5 w-5" /></button>
                                            </div>
                                        ))}
                                        {!businessData.products.length && <p className="py-8 text-center text-sm text-gray-500">No products yet.</p>}
                                    </div>
                                </div>
                            )}
                            {businessTitle === 'Seller setup & hours' && (
                                <div className="space-y-5 p-5">
                                    <p className="rounded-xl border border-emerald-400/15 bg-emerald-400/5 p-4 text-sm leading-6 text-gray-300">Shopkeepers sign in with their Ducor account, then register the shop here. Add the legal owner, shop address and PAN/GSTIN, upload the requested identity and business documents, and submit for review. Only approved shops can appear in Shopping.</p>
                                    <section className="rounded-xl border border-white/10 bg-[#182329] p-4"><h3 className="mb-3 font-semibold text-white">Shop profile customers will see</h3><SettingsForm onSubmit={saveBusinessProfile}>
                                        <Field label="Shop name" value={businessData.profile.businessName} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, businessName: value } }))} required />
                                        <Field label="Category" value={businessData.profile.category} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, category: value } }))} placeholder="Retail, food, services…" />
                                        <Field label="Shop description" value={businessData.profile.description} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, description: value } }))} />
                                        <Field label="Shop address" value={businessData.profile.address} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, address: value } }))} />
                                        <Field label="Customer support email" type="email" value={businessData.profile.supportEmail} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, supportEmail: value } }))} />
                                        <Field label="Customer support phone" value={businessData.profile.supportPhone} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, supportPhone: value } }))} />
                                        <Field label="Shop website" value={businessData.profile.websiteUrl} onChange={value => setBusinessData(current => ({ ...current, profile: { ...current.profile, websiteUrl: value } }))} />
                                        <SettingsToggle icon={<ShoppingBagIcon />} title="List this shop in Shopping" subtitle="Customers can find your shop after seller approval" value={businessData.profile.marketplaceEnabled} onClick={() => setBusinessData(current => ({ ...current, profile: { ...current.profile, marketplaceEnabled: !current.profile.marketplaceEnabled, catalogVisible: true } }))} />
                                        <PrimaryButton busy={busy}>Save shop profile</PrimaryButton>
                                    </SettingsForm></section>
                                    <div className="rounded-xl border border-white/10 bg-[#182329] p-4"><p className="text-sm font-bold text-white">Seller review: <span className="capitalize text-emerald-300">{businessData.seller.status.replaceAll('_', ' ')}</span></p><p className="mt-1 text-xs leading-5 text-gray-400">Complete your shop profile first. The marketplace listing opens after seller review. Legal information is private and only available to authorized review staff.</p>{businessData.seller.encryptionUnavailable && <p className="mt-2 text-sm text-amber-300">Seller verification data is locked because the encryption key does not match. Restore the original stable key in Render before editing or submitting this application.</p>}{businessData.seller.reviewNote && <p className="mt-2 text-sm text-amber-300">{businessData.seller.reviewNote}</p>}</div>
                                    {!businessData.seller.encryptionUnavailable && ['not_started', 'draft', 'needs_changes', 'rejected'].includes(businessData.seller.status) && <SettingsForm onSubmit={submitSellerRegistration}>
                                        <Field label="Legal owner / business name" value={sellerForm.legalName || businessData.seller.legalName || ''} onChange={value => setSellerForm(current => ({ ...current, legalName: value }))} required />
                                        <label className="block"><span className="mb-2 block text-sm font-medium text-gray-200">Seller type</span><select value={sellerForm.sellerType} onChange={event => setSellerForm(current => ({ ...current, sellerType: event.target.value }))} className="w-full rounded-lg border border-gray-700 bg-[#202c33] px-4 py-3 text-sm text-white"><option value="individual">Individual</option><option value="company">Company</option><option value="partnership">Partnership</option></select></label>
                                        <Field label="Business address" value={sellerForm.businessAddress || businessData.seller.businessAddress || ''} onChange={value => setSellerForm(current => ({ ...current, businessAddress: value }))} required />
                                        <Field label="Return address (optional)" value={sellerForm.returnAddress || businessData.seller.returnAddress || ''} onChange={value => setSellerForm(current => ({ ...current, returnAddress: value }))} />
                                        <Field label="PAN or GSTIN" value={sellerForm.taxIdentifier || businessData.seller.taxIdentifier || ''} onChange={value => setSellerForm(current => ({ ...current, taxIdentifier: value.toUpperCase() }))} required />
                                        {sellerForm.sellerType !== 'individual' && <Field label="Company / partnership registration number" value={sellerForm.registrationNumber || businessData.seller.registrationNumber || ''} onChange={value => setSellerForm(current => ({ ...current, registrationNumber: value }))} required />}
                                        <PrimaryButton busy={busy}>Save seller details</PrimaryButton>
                                    </SettingsForm>}
                                    {!businessData.seller.encryptionUnavailable && ['draft', 'needs_changes', 'rejected'].includes(businessData.seller.status) && <section className="space-y-3 rounded-xl border border-gray-800 bg-[#182329] p-4"><h3 className="font-semibold text-white">Identity and business documents</h3><p className="text-xs leading-5 text-gray-400">PDF, JPG or PNG · up to 10 MB. Files and tax identifiers are encrypted for private review.</p>{(businessData.seller.sellerType === 'company' || businessData.seller.sellerType === 'partnership' ? ['identity_proof', 'address_proof', 'tax_document', 'business_registration'] : ['identity_proof', 'address_proof', 'tax_document']).map(type => { const doc = businessData.seller.documents?.find(item => item.documentType === type); return <label key={type} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#202c33] p-3 text-xs"><span className="font-semibold text-white">{type.replaceAll('_', ' ')} · <span className="capitalize text-emerald-300">{doc?.status || 'required'}</span></span><input type="file" accept="application/pdf,image/jpeg,image/png" disabled={busy} onChange={event => { uploadSellerDocument(type, event.target.files?.[0]); event.target.value = ''; }} className="max-w-full text-gray-300" /></label>; })}<button type="button" disabled={busy} onClick={submitSellerApplication} className="w-full rounded-lg bg-violet-500 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">Submit for verification review</button></section>}
                                    <form onSubmit={saveShopSchedule} className="space-y-3 rounded-xl border border-gray-800 bg-[#182329] p-4"><h3 className="font-semibold text-white">Weekly shop hours · India time</h3>{['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((label, weekday) => { const day = businessData.schedule.find(item => item.weekday === weekday) || { weekday, opensAt: '09:00', closesAt: '18:00', isClosed: false, timezone: 'Asia/Kolkata' }; return <div key={label} className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-2 text-xs"><span className="text-gray-200">{label}</span><input aria-label={`${label} opening time`} type="time" disabled={day.isClosed} value={day.opensAt} onChange={event => setBusinessData(current => ({ ...current, schedule: current.schedule.map(item => item.weekday === weekday ? { ...item, opensAt: event.target.value } : item) }))} className="rounded-md bg-[#202c33] p-2 text-white disabled:opacity-40" /><input aria-label={`${label} closing time`} type="time" disabled={day.isClosed} value={day.closesAt} onChange={event => setBusinessData(current => ({ ...current, schedule: current.schedule.map(item => item.weekday === weekday ? { ...item, closesAt: event.target.value } : item) }))} className="rounded-md bg-[#202c33] p-2 text-white disabled:opacity-40" /><label className="flex items-center gap-1 text-gray-400"><input type="checkbox" checked={day.isClosed} onChange={event => setBusinessData(current => ({ ...current, schedule: current.schedule.map(item => item.weekday === weekday ? { ...item, isClosed: event.target.checked } : item) }))} />Closed</label></div>; })}<PrimaryButton busy={busy}>Save opening hours</PrimaryButton></form>
                                </div>
                            )}
                            {businessTitle === 'Orders & delivery' && (
                                <div className="space-y-5 p-5">
                                    <form onSubmit={addDeliveryOption} className="space-y-3 rounded-xl border border-gray-800 bg-[#182329] p-4"><h3 className="font-semibold text-white">Add delivery or pickup option</h3><label className="block"><span className="mb-2 block text-sm text-gray-200">Type</span><select value={deliveryForm.mode} onChange={event => setDeliveryForm(current => ({ ...current, mode: event.target.value }))} className="w-full rounded-lg border border-gray-700 bg-[#202c33] px-3 py-2 text-white"><option value="seller_delivery">Seller-managed delivery</option><option value="pickup">Customer pickup</option></select></label><Field label="Customer-facing label" value={deliveryForm.label} onChange={value => setDeliveryForm(current => ({ ...current, label: value }))} required /><Field label="Covered area (optional)" value={deliveryForm.area} onChange={value => setDeliveryForm(current => ({ ...current, area: value }))} /><div className="grid grid-cols-2 gap-3"><Field label="Fee (₹)" type="number" value={deliveryForm.fee} onChange={value => setDeliveryForm(current => ({ ...current, fee: value }))} /><Field label="ETA days" type="number" value={deliveryForm.etaDays} onChange={value => setDeliveryForm(current => ({ ...current, etaDays: value }))} /></div><PrimaryButton busy={busy}>Add option</PrimaryButton></form>
                                    <div className="space-y-2">{businessData.deliveryOptions.map(option => <div key={option.id} className="rounded-xl border border-white/10 bg-[#182329] p-3 text-sm"><strong>{option.label}</strong><p className="mt-1 text-xs text-gray-400">{option.mode === 'pickup' ? 'Pickup' : 'Seller delivery'} · ₹{Number(option.fee).toFixed(2)} · {option.etaDays} day ETA {option.area ? `· ${option.area}` : ''}</p></div>)}{!businessData.deliveryOptions.length && <p className="text-xs text-gray-500">Add a delivery option before customers can place orders.</p>}</div>
                                    <section className="space-y-3"><h3 className="font-semibold">Recent orders</h3>{businessData.orders.map(order => { const next = order.status === 'requested' && !['seller_confirmed', 'provider_verified'].includes(order.paymentStatus) ? null : ({ requested: 'accepted', paid: 'accepted', accepted: 'preparing', preparing: order.deliveryMode === 'pickup' ? 'ready_for_pickup' : 'out_for_delivery', out_for_delivery: 'completed', ready_for_pickup: 'completed' })[order.status]; return <article key={order.id} className="rounded-xl border border-white/10 bg-[#182329] p-3"><div className="flex justify-between gap-2"><strong>Order #{order.id}</strong><span className="text-xs capitalize text-emerald-300">{order.status.replaceAll('_', ' ')}</span></div><p className="mt-1 text-xs text-gray-400">{order.items.map(item => `${item.quantity} × ${item.name}`).join(', ')} · ₹{Number(order.total).toFixed(2)} · payment {order.paymentStatus?.replaceAll('_', ' ') || 'pending'}</p>{order.guestBuyer && <p className="mt-1 text-xs leading-5 text-gray-300">Guest buyer: {order.guestBuyer.name} · {order.guestBuyer.phone} · {order.guestBuyer.email}</p>}{order.deliveryAddress && <p className="mt-1 text-xs text-gray-400">{order.deliveryAddress}</p>}{order.status === 'requested' && order.paymentStatus === 'seller_arranged' && <button disabled={busy} onClick={() => updateMarketplaceOrder(order.id, 'seller_confirmed')} className="mt-3 rounded-lg bg-amber-400 px-3 py-2 text-xs font-bold text-black disabled:opacity-50">Confirm payment received</button>}{next && order.status !== 'requested' && <button disabled={busy} onClick={() => updateMarketplaceOrder(order.id, next)} className="mt-3 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-bold text-black disabled:opacity-50">Mark {next.replaceAll('_', ' ')}</button>}</article>; })}{!businessData.orders.length && <p className="text-xs text-gray-500">Customer order requests will appear here.</p>}</section>
                                    <section className="space-y-2"><h3 className="font-semibold">Affiliate earnings</h3>{businessData.affiliateCommissions.map((entry, index) => <div key={`${entry.orderId}-${index}`} className="flex justify-between rounded-lg bg-[#182329] p-3 text-xs"><span>Order #{entry.orderId}</span><span>₹{Number(entry.amount).toFixed(2)} · {entry.status.replaceAll('_', ' ')}</span></div>)}{!businessData.affiliateCommissions.length && <p className="text-xs text-gray-500">Conversions from your product links will appear here. Commissions stay pending until seller payouts are configured.</p>}</section>
                                </div>
                            )}
                            {businessTitle === 'Auto reply / Chatbot' && (
                                <SettingsForm onSubmit={saveBusinessAutomation}>
                                    <SettingsToggle icon={<ChatBubbleBottomCenterTextIcon />} title="Enable business auto reply" subtitle="Respond automatically when a customer messages" value={businessData.automation.enabled} onClick={() => setBusinessData(current => ({ ...current, automation: { ...current.automation, enabled: !current.automation.enabled } }))} />
                                    <SettingsToggle icon={<SparklesIcon />} title="AI customer support" subtitle="Opt in: while your app is online, customer messages are processed by the configured AI provider. Enabling this also turns on auto-replies; AI replies are labeled." value={businessData.automation.aiEnabled} onClick={() => setBusinessData(current => { const aiEnabled = !current.automation.aiEnabled; return { ...current, automation: { ...current.automation, aiEnabled, enabled: aiEnabled || current.automation.enabled } }; })} />
                                    <Field label="Welcome reply" value={businessData.automation.welcomeMessage} onChange={value => setBusinessData(current => ({ ...current, automation: { ...current.automation, welcomeMessage: value } }))} />
                                    <Field label="Away message" value={businessData.automation.awayMessage} onChange={value => setBusinessData(current => ({ ...current, automation: { ...current.automation, awayMessage: value } }))} />
                                    <label className="block"><span className="mb-2 block text-sm font-medium text-gray-200">Keyword chatbot rules</span><textarea rows={6} value={keywordRulesText} onChange={e => setKeywordRulesText(e.target.value)} placeholder={'price => Our price list is in the catalog.\nhours => We are open Mon–Sat, 9 AM–7 PM.'} className="w-full rounded-lg border border-gray-700 bg-[#202c33] px-4 py-3 text-sm text-white outline-none focus:border-violet-500" /><p className="mt-1 text-xs text-gray-500">One rule per line: keyword =&gt; reply</p></label>
                                    <PrimaryButton busy={busy}>Save chatbot</PrimaryButton>
                                </SettingsForm>
                            )}
                            {businessTitle === 'Analytics dashboard' && (
                                <div className="grid grid-cols-2 gap-3 p-5">
                                    <Stat label="Messages sent" value={businessAnalytics?.messagesSent ?? '—'} />
                                    <Stat label="Messages received" value={businessAnalytics?.messagesReceived ?? '—'} />
                                    <Stat label="Conversations" value={businessAnalytics?.conversations ?? '—'} />
                                    <Stat label="Catalog products" value={businessAnalytics?.products ?? '—'} />
                                    <Stat label="Profile views" value={businessAnalytics?.profileViews ?? '—'} />
                                    <Stat label="Auto replies" value={businessAnalytics?.autoRepliesSent ?? '—'} />
                                </div>
                            )}
                        </>
                    )}

                    {screen === 'activity' && (
                        <ActivityScreen
                            activityTab={activityTab}
                            setActivityTab={setActivityTab}
                            activityLoading={activityLoading}
                            blockedUsers={blockedUsers}
                            activityData={activityData}
                            onUnblock={handleUnblockFromActivity}
                        />
                    )}

                    {screen === 'about' && <AboutCheetChat compact />}

                    {screen === 'guide' && (
                        <div className="p-5 space-y-6">
                            <div className="rounded-3xl border border-[#25d366]/40 bg-gradient-to-br from-[#25d366]/15 via-[#111b21] to-[#162923] p-6 text-center shadow-xl shadow-[#25d366]/10">
                                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#25d366]/20 border border-[#25d366]/40 text-[#25d366] mb-4 shadow-lg shadow-[#25d366]/20">
                                    <SparklesIcon className="h-8 w-8" />
                                </div>
                                <span className="inline-block rounded-full bg-[#25d366]/15 border border-[#25d366]/30 px-3 py-1 text-[11px] font-black text-[#25d366] uppercase tracking-wider mb-2">
                                    Interactive Walkthrough
                                </span>
                                <h3 className="text-xl font-black text-white">Live Feature & Settings Tour</h3>
                                <p className="mt-2 text-xs leading-relaxed text-gray-300 max-w-md mx-auto">
                                    Experience an interactive walkthrough of all features and settings on your live screen with targeted reticles and the prominent <strong>Got it!</strong> action button.
                                </p>
                                <button
                                    type="button"
                                    onClick={() => {
                                        onClose();
                                        setTimeout(() => {
                                            window.dispatchEvent(new CustomEvent('cheetchat-start-tour'));
                                        }, 150);
                                    }}
                                    className="mt-5 w-full flex items-center justify-center gap-2 rounded-xl bg-[#25d366] hover:bg-[#20bd5a] text-[#07090c] font-black py-4 px-6 text-sm uppercase tracking-wider shadow-[0_0_25px_rgba(37,211,102,0.35)] ring-4 ring-[#25d366]/20 transition-all hover:scale-[1.01]"
                                >
                                    <span>🎯 Start Live "Got it!" Tour Now</span>
                                </button>
                            </div>

                            <div>
                                <h4 className="text-xs font-black text-[#25d366] uppercase tracking-wider mb-3 flex items-center gap-2">
                                    <span>⚡ Complete Feature & Settings Directory</span>
                                </h4>
                                <div className="space-y-3">
                                    <div className="rounded-2xl border border-white/5 bg-[#182229] p-4">
                                        <h5 className="text-sm font-bold text-white flex items-center gap-2">
                                            <span>💬 1. Chats & Snap Secret Mode</span>
                                        </h5>
                                        <p className="mt-1.5 text-xs text-gray-300 leading-relaxed">
                                            <strong>Capabilities:</strong> End-to-end encrypted private messages, audio clips, documents, and media. Enable Snap Mode for self-destructing confidential conversations.
                                        </p>
                                    </div>

                                    <div className="rounded-2xl border border-white/5 bg-[#182229] p-4">
                                        <h5 className="text-sm font-bold text-white flex items-center gap-2">
                                            <span>🎬 2. Reels & Short Videos</span>
                                        </h5>
                                        <p className="mt-1.5 text-xs text-gray-300 leading-relaxed">
                                            <strong>Capabilities:</strong> Discover campus and nationwide viral video trends, like, comment, and publish your own clips with music soundtracks.
                                        </p>
                                    </div>

                                    <div className="rounded-2xl border border-white/5 bg-[#182229] p-4">
                                        <h5 className="text-sm font-bold text-white flex items-center gap-2">
                                            <span>🌐 3. Campus Social & Feeds</span>
                                        </h5>
                                        <p className="mt-1.5 text-xs text-gray-300 leading-relaxed">
                                            <strong>Capabilities:</strong> Share college thoughts, student discussions, and launch community polls. Follow and connect with classmates in 1 click.
                                        </p>
                                    </div>

                                    <div className="rounded-2xl border border-white/5 bg-[#182229] p-4">
                                        <h5 className="text-sm font-bold text-white flex items-center gap-2">
                                            <span>🎙️ 4. PodLive Voice Rooms</span>
                                        </h5>
                                        <p className="mt-1.5 text-xs text-gray-300 leading-relaxed">
                                            <strong>Capabilities:</strong> Drop in or host live voice lounges, late-night campus debates, and group study rooms with stage speaker management.
                                        </p>
                                    </div>

                                    <div className="rounded-2xl border border-white/5 bg-[#182229] p-4">
                                        <h5 className="text-sm font-bold text-white flex items-center gap-2">
                                            <span>✨ 5. Ducor AI Copilot</span>
                                        </h5>
                                        <p className="mt-1.5 text-xs text-gray-300 leading-relaxed">
                                            <strong>Capabilities:</strong> 24/7 intelligent study tutor, coding mentor, and creative AI generator for essays, notes, and wallpapers.
                                        </p>
                                    </div>

                                    <div className="rounded-2xl border border-white/5 bg-[#182229] p-4">
                                        <h5 className="text-sm font-bold text-white flex items-center gap-2">
                                            <span>👤 6. Campus Profile Settings</span>
                                        </h5>
                                        <p className="mt-1.5 text-xs text-gray-300 leading-relaxed">
                                            <strong>Capabilities:</strong> Update your University / College, City, Avatar, Bio, and unique @handle anytime so classmates can find you.
                                        </p>
                                    </div>

                                    <div className="rounded-2xl border border-white/5 bg-[#182229] p-4">
                                        <h5 className="text-sm font-bold text-white flex items-center gap-2">
                                            <span>🔒 7. Privacy & Two-Factor Security (2FA)</span>
                                        </h5>
                                        <p className="mt-1.5 text-xs text-gray-300 leading-relaxed">
                                            <strong>Capabilities:</strong> Hide Last Seen, Online Status, Profile Photo, and Read Receipts. Activate 2FA to keep your account fully protected.
                                        </p>
                                    </div>

                                    <div className="rounded-2xl border border-white/5 bg-[#182229] p-4">
                                        <h5 className="text-sm font-bold text-white flex items-center gap-2">
                                            <span>🎨 8. Chat Appearance & Wallpapers</span>
                                        </h5>
                                        <p className="mt-1.5 text-xs text-gray-300 leading-relaxed">
                                            <strong>Capabilities:</strong> Personalize chat bubble colors, dark mode themes, font sizing, and custom high-resolution wallpapers.
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {screen === 'help' && (
                        <>
                            <Hero icon={<LifebuoyIcon />} title="How can we help?" text="Manage account access and sensitive account actions from one secure place." />
                            <SectionLabel>Account management</SectionLabel>
                            <SettingsGroup>
                                <SettingsRow icon={<KeyIcon />} title="Change your password" subtitle="Update your password securely" onClick={() => go('password')} />
                                <SettingsRow icon={<TrashIcon />} title="Delete your account" subtitle="Understand and permanently delete your account" onClick={() => go('delete')} danger />
                            </SettingsGroup>
                            <SectionLabel>Popular help</SectionLabel>
                            <SettingsGroup>
                                <InfoRow title="Account recovery" text="Use Forgot password on the login screen to receive a secure recovery link." />
                                <InfoRow title="Privacy and safety" text="Use Privacy settings to control last seen, keyboard privacy, and verification." />
                                <InfoRow title="About account deletion" text="Deletion is permanent. Your profile, messages, posts, reels, status updates, and account relationships are removed." />
                            </SettingsGroup>
                        </>
                    )}

                    {screen === 'password' && (
                        <SettingsForm onSubmit={changePassword}>
                            <Hero icon={<KeyIcon />} title="Create a strong password" text="Use at least 8 characters. Your current password is required to protect your account." />
                            <Field label="Current password" type="password" value={passwords.currentPassword} onChange={value => setPasswords({ ...passwords, currentPassword: value })} required />
                            <Field label="New password" type="password" value={passwords.newPassword} onChange={value => setPasswords({ ...passwords, newPassword: value })} required minLength={8} />
                            <Field label="Confirm new password" type="password" value={passwords.confirmPassword} onChange={value => setPasswords({ ...passwords, confirmPassword: value })} required minLength={8} />
                            <PrimaryButton busy={busy}>Change password</PrimaryButton>
                        </SettingsForm>
                    )}

                    {screen === 'delete' && (
                        <SettingsForm onSubmit={deleteAccount}>
                            <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-5">
                                <ExclamationTriangleIcon className="mb-3 h-8 w-8 text-red-400" />
                                <h3 className="font-semibold text-white">This action is permanent</h3>
                                <p className="mt-2 text-sm leading-6 text-gray-300">Your profile, messages, contacts, posts, reels, status updates, and account relationships will be permanently removed. You cannot undo this.</p>
                            </div>
                            <Field label="Current password" type="password" value={deletion.password} onChange={value => setDeletion({ ...deletion, password: value })} required />
                            <Field label={<>Type <strong className="text-white">{user?.username}</strong> to confirm</>} value={deletion.confirmation} onChange={value => setDeletion({ ...deletion, confirmation: value })} required />
                            <button disabled={busy || deletion.confirmation !== user?.username || !deletion.password} className="w-full rounded-lg bg-red-500 px-4 py-3 text-sm font-semibold text-white hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-40">{busy ? 'Deleting account...' : 'Permanently delete account'}</button>
                        </SettingsForm>
                    )}
                </div>
            </div>

            {showDownloadPopup && (
                <div
                    className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="download-cheetchat-title"
                    onClick={() => setShowDownloadPopup(false)}
                >
                    <div className="w-full max-w-md overflow-hidden rounded-3xl border border-white/10 bg-[#17232a] shadow-2xl" onClick={event => event.stopPropagation()}>
                        <div className="relative bg-gradient-to-br from-[#00a884]/25 via-[#17232a] to-violet-500/20 px-6 pb-5 pt-7 text-center">
                            <button onClick={() => setShowDownloadPopup(false)} title="Close download popup" className="absolute right-3 top-3 rounded-full p-2 text-gray-300 hover:bg-white/10">
                                <XMarkIcon className="h-5 w-5" />
                            </button>
                            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[#00a884] text-white shadow-lg shadow-[#00a884]/20">
                                <ArrowDownTrayIcon className="h-8 w-8" />
                            </div>
                            <h3 id="download-cheetchat-title" className="mt-4 text-2xl font-black text-white">Get Ducor</h3>
                            <p className="mt-2 text-sm leading-6 text-gray-300">Download the latest Android app and stay connected with chat, calls, reels, games and more.</p>
                        </div>
                        <div className="space-y-3 p-5">
                            <a href="https://docs.google.com/uc?export=download&id=1Ljn280n5VmWfD1kEl7u_AAyZ-2S6L1s9" target="_blank" rel="noopener noreferrer" className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#00a884] px-4 py-3.5 text-sm font-black text-white transition hover:bg-[#06bd96]">
                                <ArrowDownTrayIcon className="h-5 w-5" /> Download APK
                            </a>
                            <a href="https://dashing-stroopwafel-898bd9.netlify.app/#app" target="_blank" rel="noopener noreferrer" className="block w-full rounded-xl border border-white/10 px-4 py-3 text-center text-sm font-semibold text-gray-200 transition hover:bg-white/5">
                                Open Ducor download page
                            </a>
                            <p className="text-center text-[11px] leading-4 text-gray-500">Android may ask you to allow installation from your browser. Install only if you trust the source.</p>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

const Notice = ({ type, children }) => <div className={`mx-5 mt-5 rounded-lg border px-4 py-3 text-sm ${type === 'success' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-red-500/30 bg-red-500/10 text-red-300'}`}>{children}</div>;
const Hero = ({ icon, title, text }) => <div className="m-5 rounded-xl border border-[#00a884]/20 bg-[#00a884]/10 p-5"><span className="mb-3 block h-8 w-8 text-[#00a884] [&>svg]:h-8 [&>svg]:w-8">{icon}</span><h3 className="text-base font-semibold text-white">{title}</h3><p className="mt-1 text-sm leading-6 text-gray-400">{text}</p></div>;
const SectionLabel = ({ children }) => <p className="px-5 pb-2 pt-5 text-xs font-semibold uppercase tracking-wide text-[#00a884]">{children}</p>;
const SettingsGroup = ({ children }) => <div className="border-y border-gray-800 bg-[#111b21]">{children}</div>;
const SettingsForm = ({ children, onSubmit }) => <form onSubmit={onSubmit} className="space-y-5 p-5">{children}</form>;
const Field = ({ label, value, onChange, type = 'text', ...props }) => <label className="block"><span className="mb-2 block text-sm font-medium text-gray-200">{label}</span><input type={type} value={value} onChange={event => onChange(event.target.value)} className="w-full rounded-lg border border-gray-700 bg-[#202c33] px-3 py-3 text-sm text-white outline-none placeholder:text-gray-600 focus:border-[#00a884]" {...props} /></label>;
const PrimaryButton = ({ children, busy }) => <button disabled={busy} className="w-full rounded-lg bg-[#00a884] px-4 py-3 text-sm font-semibold text-white hover:bg-[#069b7e] disabled:opacity-50">{busy ? 'Please wait...' : children}</button>;
const SettingsRow = ({ icon, title, subtitle, onClick, danger = false }) => <button type="button" onClick={onClick} disabled={!onClick} className="flex w-full items-center gap-4 border-b border-gray-800/70 px-5 py-4 text-left last:border-b-0 hover:bg-white/5 disabled:cursor-default"><span className={`h-6 w-6 [&>svg]:h-6 [&>svg]:w-6 ${danger ? 'text-red-400' : 'text-gray-400'}`}>{icon}</span><span className="min-w-0 flex-1"><span className={`block text-sm font-medium ${danger ? 'text-red-400' : 'text-white'}`}>{title}</span><span className="mt-0.5 block truncate text-xs text-gray-500">{subtitle}</span></span>{onClick && <ChevronRightIcon className="h-4 w-4 text-gray-600" />}</button>;
const SettingsToggle = ({ icon, title, subtitle, value, onClick }) => <button type="button" role="switch" aria-checked={value} onClick={onClick} className="flex w-full items-center gap-4 border-b border-gray-800/70 px-5 py-4 text-left last:border-b-0 hover:bg-white/5"><span className="h-6 w-6 text-gray-400 [&>svg]:h-6 [&>svg]:w-6">{icon}</span><span className="min-w-0 flex-1"><span className="block text-sm font-medium text-white">{title}</span><span className="mt-0.5 block text-xs text-gray-500">{subtitle}</span></span><span className={`h-6 w-11 rounded-full p-0.5 transition ${value ? 'bg-[#00a884]' : 'bg-gray-700'}`}><span className={`block h-5 w-5 rounded-full bg-white transition ${value ? 'translate-x-5' : ''}`} /></span></button>;
const ChoiceRow = ({ title, value, onChange, options }) => <div className="border-b border-gray-800/70 px-5 py-4 last:border-b-0"><p className="mb-3 text-sm font-medium text-white">{title}</p><div className="flex flex-wrap gap-2">{options.map(([id, label]) => <button type="button" key={id} onClick={() => onChange(id)} className={`rounded-full border px-3 py-1.5 text-xs ${value === id ? 'border-[#00a884] bg-[#00a884]/15 text-[#00a884]' : 'border-gray-700 text-gray-400 hover:border-gray-500'}`}>{label}</button>)}</div></div>;
const AudienceInput = ({ value, onChange, mode }) => <label className="block border-b border-gray-800/70 px-5 py-4"><span className="mb-2 block text-xs font-medium text-gray-300">{mode === 'only' ? 'Only these contacts' : 'Hide from these contacts'}</span><textarea value={value} onChange={event => onChange(event.target.value)} rows={3} placeholder="Names or @handles, comma separated" className="w-full resize-none rounded-xl border border-gray-700 bg-[#202c33] px-3 py-2 text-sm text-white outline-none placeholder:text-gray-600 focus:border-[#00a884]" /><span className="mt-1 block text-[11px] text-gray-500">Example: @rahul, Priya, Family group</span></label>;
const InfoRow = ({ title, text }) => <div className="border-b border-gray-800/70 px-5 py-4 last:border-b-0"><p className="text-sm font-medium text-white">{title}</p><p className="mt-1 text-xs leading-5 text-gray-500">{text}</p></div>;
const Stat = ({ label, value }) => <div className="rounded-xl border border-gray-800 bg-[#202c33] p-4"><p className="text-xs text-gray-500">{label}</p><p className="mt-2 text-lg font-semibold text-white">{value}</p></div>;

const ActivityScreen = ({ activityTab, setActivityTab, activityLoading, blockedUsers, activityData, onUnblock }) => {
    const tabs = [
        { id: 'blocked', label: 'Blocked', icon: <NoSymbolIcon className="h-4 w-4" />, count: blockedUsers.length },
        { id: 'likes', label: 'Likes', icon: <HeartSolid className="h-4 w-4" />, count: (activityData.likedReels?.length || 0) + (activityData.likedPosts?.length || 0) },
        { id: 'comments', label: 'Comments', icon: <ChatBubbleOvalLeftIcon className="h-4 w-4" />, count: (activityData.reelComments?.length || 0) + (activityData.postComments?.length || 0) },
    ];

    if (activityLoading) {
        return (
            <div className="flex flex-col items-center justify-center py-20">
                <div className="w-10 h-10 border-3 border-gray-700 border-t-[#00a884] rounded-full animate-spin mb-4"></div>
                <p className="text-gray-500 text-sm">Loading your activity...</p>
            </div>
        );
    }

    return (
        <>
            {/* Stats Overview */}
            <div className="grid grid-cols-3 gap-3 p-5">
                <div className="rounded-xl border border-gray-800 bg-[#202c33] p-3 text-center">
                    <NoSymbolIcon className="h-5 w-5 text-red-400 mx-auto mb-1" />
                    <p className="text-lg font-bold text-white">{blockedUsers.length}</p>
                    <p className="text-[10px] text-gray-500 font-medium">Blocked</p>
                </div>
                <div className="rounded-xl border border-gray-800 bg-[#202c33] p-3 text-center">
                    <HeartSolid className="h-5 w-5 text-red-500 mx-auto mb-1" />
                    <p className="text-lg font-bold text-white">{(activityData.likedReels?.length || 0) + (activityData.likedPosts?.length || 0)}</p>
                    <p className="text-[10px] text-gray-500 font-medium">Likes</p>
                </div>
                <div className="rounded-xl border border-gray-800 bg-[#202c33] p-3 text-center">
                    <ChatBubbleOvalLeftIcon className="h-5 w-5 text-blue-400 mx-auto mb-1" />
                    <p className="text-lg font-bold text-white">{(activityData.reelComments?.length || 0) + (activityData.postComments?.length || 0)}</p>
                    <p className="text-[10px] text-gray-500 font-medium">Comments</p>
                </div>
            </div>

            {/* Tab Switcher */}
            <div className="flex mx-5 mb-4 rounded-xl bg-[#202c33] p-1 border border-gray-800">
                {tabs.map(tab => (
                    <button
                        key={tab.id}
                        onClick={() => setActivityTab(tab.id)}
                        className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-xs font-semibold transition-all ${
                            activityTab === tab.id
                                ? 'bg-[#00a884] text-white shadow-lg shadow-[#00a884]/20'
                                : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        {tab.icon}
                        {tab.label}
                        {tab.count > 0 && (
                            <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold ${
                                activityTab === tab.id ? 'bg-white/20' : 'bg-gray-700'
                            }`}>{tab.count}</span>
                        )}
                    </button>
                ))}
            </div>

            {/* Blocked Tab */}
            {activityTab === 'blocked' && (
                <div className="px-5 pb-5 space-y-2">
                    {blockedUsers.length === 0 ? (
                        <EmptyState icon={<NoSymbolIcon className="h-10 w-10" />} title="No blocked accounts" subtitle="Accounts you block won't be able to contact you or see your content." />
                    ) : blockedUsers.map(item => (
                        <div key={item.id} className="flex items-center gap-3 rounded-xl border border-gray-800 bg-[#1a2429] p-3 hover:bg-[#202c33] transition-colors">
                            <img src={item.user.avatar} alt="" className="h-11 w-11 rounded-full object-cover border border-gray-700" />
                            <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold text-white truncate">{item.user.username}</p>
                                {item.user.platformId && <p className="text-[11px] text-violet-400 font-medium">@{item.user.platformId}</p>}
                                <p className="text-[10px] text-gray-600 mt-0.5">Blocked {timeAgo(item.blockedAt)}</p>
                            </div>
                            <button
                                onClick={() => onUnblock(item.user.id)}
                                className="px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-400 text-xs font-semibold hover:bg-red-500/20 transition-colors"
                            >
                                Unblock
                            </button>
                        </div>
                    ))}
                </div>
            )}

            {/* Likes Tab */}
            {activityTab === 'likes' && (
                <div className="px-5 pb-5 space-y-4">
                    {/* Liked Reels */}
                    {activityData.likedReels?.length > 0 && (
                        <>
                            <p className="text-xs font-semibold uppercase tracking-wide text-[#00a884] flex items-center gap-1.5">
                                <FilmIcon className="h-3.5 w-3.5" /> Liked Reels
                            </p>
                            <div className="space-y-2">
                                {activityData.likedReels.map(item => (
                                    <div key={item.id} className="flex items-center gap-3 rounded-xl border border-gray-800 bg-[#1a2429] p-3 hover:bg-[#202c33] transition-colors">
                                        <div className="relative h-14 w-10 rounded-lg overflow-hidden bg-gray-800 shrink-0 border border-gray-700">
                                            <video src={item.videoUrl} className="h-full w-full object-cover" muted preload="metadata" />
                                            <div className="absolute inset-0 bg-black/30 flex items-center justify-center">
                                                <HeartSolid className="h-4 w-4 text-red-500" />
                                            </div>
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-2">
                                                <img src={item.user.avatar} alt="" className="h-5 w-5 rounded-full object-cover" />
                                                <p className="text-xs font-semibold text-white truncate">@{item.user.platformId || item.user.username}</p>
                                            </div>
                                            <p className="text-xs text-gray-400 mt-1 line-clamp-1">{item.caption || 'No caption'}</p>
                                        </div>
                                        <p className="text-[10px] text-gray-600 shrink-0">{timeAgo(item.likedAt)}</p>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}

                    {/* Liked Posts */}
                    {activityData.likedPosts?.length > 0 && (
                        <>
                            <p className="text-xs font-semibold uppercase tracking-wide text-[#00a884] flex items-center gap-1.5 mt-2">
                                <PhotoIcon className="h-3.5 w-3.5" /> Liked Posts
                            </p>
                            <div className="space-y-2">
                                {activityData.likedPosts.map(item => (
                                    <div key={item.id} className="flex items-center gap-3 rounded-xl border border-gray-800 bg-[#1a2429] p-3 hover:bg-[#202c33] transition-colors">
                                        {item.mediaUrl ? (
                                            <div className="relative h-12 w-12 rounded-lg overflow-hidden bg-gray-800 shrink-0 border border-gray-700">
                                                {item.mediaType === 'video' ? (
                                                    <video src={item.mediaUrl} className="h-full w-full object-cover" muted preload="metadata" />
                                                ) : (
                                                    <img src={item.mediaUrl} alt="" className="h-full w-full object-cover" />
                                                )}
                                                <div className="absolute inset-0 bg-black/30 flex items-center justify-center">
                                                    <HeartSolid className="h-4 w-4 text-red-500" />
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="h-12 w-12 rounded-lg bg-gradient-to-br from-pink-500/20 to-red-500/20 flex items-center justify-center shrink-0 border border-gray-700">
                                                <HeartSolid className="h-5 w-5 text-red-500" />
                                            </div>
                                        )}
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-2">
                                                <img src={item.user.avatar} alt="" className="h-5 w-5 rounded-full object-cover" />
                                                <p className="text-xs font-semibold text-white truncate">@{item.user.platformId || item.user.username}</p>
                                            </div>
                                            <p className="text-xs text-gray-400 mt-1 line-clamp-1">{item.caption || 'No caption'}</p>
                                        </div>
                                        <p className="text-[10px] text-gray-600 shrink-0">{timeAgo(item.likedAt)}</p>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}

                    {(activityData.likedReels?.length || 0) + (activityData.likedPosts?.length || 0) === 0 && (
                        <EmptyState icon={<HeartIcon className="h-10 w-10" />} title="No likes yet" subtitle="Posts and reels you like will appear here." />
                    )}
                </div>
            )}

            {/* Comments Tab */}
            {activityTab === 'comments' && (
                <div className="px-5 pb-5 space-y-4">
                    {/* Reel Comments */}
                    {activityData.reelComments?.length > 0 && (
                        <>
                            <p className="text-xs font-semibold uppercase tracking-wide text-[#00a884] flex items-center gap-1.5">
                                <FilmIcon className="h-3.5 w-3.5" /> Reel Comments
                            </p>
                            <div className="space-y-2">
                                {activityData.reelComments.map(item => (
                                    <div key={item.id} className="rounded-xl border border-gray-800 bg-[#1a2429] p-3 hover:bg-[#202c33] transition-colors">
                                        <div className="flex items-center gap-2 mb-2">
                                            <img src={item.reelUser.avatar} alt="" className="h-5 w-5 rounded-full object-cover" />
                                            <p className="text-xs font-semibold text-white truncate">on @{item.reelUser.platformId || item.reelUser.username}'s reel</p>
                                            <p className="text-[10px] text-gray-600 ml-auto shrink-0">{timeAgo(item.commentedAt)}</p>
                                        </div>
                                        <div className="flex items-start gap-2.5">
                                            <ChatBubbleOvalLeftIcon className="h-4 w-4 text-blue-400 mt-0.5 shrink-0" />
                                            <p className="text-sm text-gray-200 leading-relaxed">"{item.content}"</p>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}

                    {/* Post Comments */}
                    {activityData.postComments?.length > 0 && (
                        <>
                            <p className="text-xs font-semibold uppercase tracking-wide text-[#00a884] flex items-center gap-1.5 mt-2">
                                <PhotoIcon className="h-3.5 w-3.5" /> Post Comments
                            </p>
                            <div className="space-y-2">
                                {activityData.postComments.map(item => (
                                    <div key={item.id} className="rounded-xl border border-gray-800 bg-[#1a2429] p-3 hover:bg-[#202c33] transition-colors">
                                        <div className="flex items-center gap-2 mb-2">
                                            <img src={item.postUser.avatar} alt="" className="h-5 w-5 rounded-full object-cover" />
                                            <p className="text-xs font-semibold text-white truncate">on @{item.postUser.platformId || item.postUser.username}'s post</p>
                                            <p className="text-[10px] text-gray-600 ml-auto shrink-0">{timeAgo(item.commentedAt)}</p>
                                        </div>
                                        <div className="flex items-start gap-2.5">
                                            <ChatBubbleOvalLeftIcon className="h-4 w-4 text-blue-400 mt-0.5 shrink-0" />
                                            <p className="text-sm text-gray-200 leading-relaxed">"{item.content}"</p>
                                        </div>
                                        {item.postCaption && (
                                            <p className="text-[11px] text-gray-600 mt-2 ml-6.5 line-clamp-1 italic">Post: {item.postCaption}</p>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </>
                    )}

                    {(activityData.reelComments?.length || 0) + (activityData.postComments?.length || 0) === 0 && (
                        <EmptyState icon={<ChatBubbleOvalLeftIcon className="h-10 w-10" />} title="No comments yet" subtitle="Comments you make on posts and reels will appear here." />
                    )}
                </div>
            )}
        </>
    );
};

const EmptyState = ({ icon, title, subtitle }) => (
    <div className="flex flex-col items-center justify-center py-12 text-center">
        <div className="w-16 h-16 rounded-2xl bg-gray-800/50 border border-gray-700 flex items-center justify-center mb-4 text-gray-600">
            {icon}
        </div>
        <p className="text-sm font-semibold text-white mb-1">{title}</p>
        <p className="text-xs text-gray-500 max-w-[220px] leading-relaxed">{subtitle}</p>
    </div>
);

export default SettingsModal;
