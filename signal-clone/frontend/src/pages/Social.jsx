import React, { useContext, useEffect, useRef, useState, useCallback } from 'react';
import axios from 'axios';
import { AuthContext } from '../context/AuthContext';
import {
    ArrowLeftIcon, PhotoIcon, HeartIcon, ChatBubbleOvalLeftIcon,
    PlusIcon, UserPlusIcon, CheckIcon, XMarkIcon,
    TrashIcon, UsersIcon, ArrowPathRoundedSquareIcon, ShareIcon,
    PencilIcon, LinkIcon, CalendarIcon, ArrowUpTrayIcon, UserCircleIcon,
    EllipsisHorizontalIcon, MagnifyingGlassIcon, BookmarkIcon,
    HomeIcon, SparklesIcon, ChartBarIcon, CameraIcon, NewspaperIcon
} from '@heroicons/react/24/outline';
import {
    HeartIcon as HeartSolidIcon,
    ArrowPathRoundedSquareIcon as RetweetSolidIcon,
    BookmarkIcon as BookmarkSolidIcon
} from '@heroicons/react/24/solid';
import FullscreenMediaModal from '../components/FullscreenMediaModal';
import NestedComment from '../components/NestedComment';
import LinkifiedText from '../components/LinkifiedText';
import { getSafeWebsiteUrl } from '../utils/safeUrl';
import SocialShareSheet from '../components/SocialShareSheet';
import ProCameraStudio from '../components/ProCameraStudio';
import { useBackHandler } from '../utils/backNavigation';
import { isSocialFeedCacheFresh, loadSocialFeedCache, saveSocialFeedCache } from '../utils/socialFeedCache';
import { useNavigate, usePathname } from '../utils/clientRouter';
import { getRazorpayUpiCheckoutConfig, getRazorpayUpiPrefill } from '../utils/razorpayCheckout';
import { getPremiumLimits, getPremiumTier, getPremiumTierForPlan } from '../utils/premiumAccess';

const authHeaders = (token) => ({ Authorization: `Bearer ${token}` });
const feedCacheKey = (userId, feed) => `${userId || 'guest'}:${feed}`;
const countThreadComments = comments => comments.reduce((count, item) => count + 1 + countThreadComments(item.replies || []), 0);

const readVideoDuration = file => new Promise(resolve => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    video.preload = 'metadata';
    video.onloadedmetadata = () => { const duration = Number.isFinite(video.duration) ? video.duration : 0; URL.revokeObjectURL(url); resolve(duration); };
    video.onerror = () => { URL.revokeObjectURL(url); resolve(0); };
    video.src = url;
});

const newPaymentRequestId = () => crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
const loadRazorpayCheckout = () => new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve();
    const existing = document.querySelector('script[data-cheetchat-razorpay]');
    if (existing) { existing.addEventListener('load', resolve, { once: true }); existing.addEventListener('error', reject, { once: true }); return; }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js'; script.async = true; script.dataset.cheetchatRazorpay = '1';
    script.onload = resolve; script.onerror = () => reject(new Error('Premium checkout failed to load')); document.head.appendChild(script);
});

const VerifiedBadge = ({ premium }) => premium ? <span title="Premium verified" className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#ff6a3d] text-[10px] font-black text-white">✓</span> : null;

const CheetChatLogo = ({ className, style, hideTextOnMobile = true }) => (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, ...style }} className={className}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} className="w-8 h-8 text-[#ff6a3d] flex-shrink-0">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8.625 12a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H8.25m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H12m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0h-.375M21 12c0 4.556-4.03 8.25-9 8.25a9.764 9.764 0 01-2.555-.337A5.972 5.972 0 015.41 18.97a5.969 5.969 0 01-.774-2.814c0-.19.054-.379.161-.541A7.994 7.994 0 014.5 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25z" />
        </svg>
        <span className={`${hideTextOnMobile ? 'hidden xl:inline' : 'inline'} font-black tracking-wider text-xl bg-gradient-to-r from-blue-400 to-[#ff6a3d] bg-clip-text text-transparent`} style={{ fontFamily: 'system-ui, sans-serif' }}>
            Ducor
        </span>
    </div>
);


const formatDate = (d) => {
    if (!d) return '';
    const date = new Date(d);
    const now = new Date();
    const diffMs = now - date;
    const diffSecs = Math.floor(diffMs / 1000);
    const diffMins = Math.floor(diffSecs / 60);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);
    if (diffSecs < 60) return diffSecs + 's';
    if (diffMins < 60) return diffMins + 'm';
    if (diffHours < 24) return diffHours + 'h';
    if (diffDays < 7) return diffDays + 'd';
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const fmtCount = (n) => {
    if (!n) return 0;
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    return n;
};

const FeedVideo = ({ src, multi, muted, autoplay, onOpen }) => {
    const containerRef = useRef(null);
    const videoRef = useRef(null);
    const [nearViewport, setNearViewport] = useState(false);
    const [visible, setVisible] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const preloadObserver = new IntersectionObserver(([entry]) => {
            if (entry.isIntersecting) setNearViewport(true);
        }, { threshold: 0.01, rootMargin: '500px 0px' });
        const playbackObserver = new IntersectionObserver(([entry]) => {
            setVisible(entry.isIntersecting && entry.intersectionRatio >= 0.55);
        }, { threshold: [0, 0.55] });
        if (containerRef.current) {
            preloadObserver.observe(containerRef.current);
            playbackObserver.observe(containerRef.current);
        }
        return () => {
            preloadObserver.disconnect();
            playbackObserver.disconnect();
        };
    }, []);

    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;
        if (autoplay && visible) video.play().catch(() => {});
        else video.pause();
    }, [autoplay, visible, nearViewport]);

    if (failed) return <div className="flex min-h-36 items-center justify-center bg-[#16181c] px-4 text-center text-xs text-[#71767b]">This media is no longer available.</div>;

    return (
        <div ref={containerRef} style={{ position: 'relative', cursor: 'pointer' }} onClick={onOpen}>
            <video
                ref={videoRef}
                src={nearViewport ? src : undefined}
                style={{ width: '100%', height: multi ? 255 : 'auto', maxHeight: 500, objectFit: 'contain', background: '#000', display: 'block' }}
                preload={nearViewport ? 'metadata' : 'none'}
                muted={muted}
                loop={autoplay}
                controls
                playsInline
                onError={() => setFailed(true)}
            />
            {!visible && <div style={{ pointerEvents: 'none', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.12)' }}>
                <div style={{ width: 56, height: 56, borderRadius: '50%', background: 'rgba(15,20,25,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <svg viewBox="0 0 24 24" fill="white" style={{ width: 28, height: 28, marginLeft: 4 }}><path d="M8 5v14l11-7z" /></svg>
                </div>
            </div>}
        </div>
    );
};

const CheetChatLoading = () => (
    <div className="reddit-feed-skeleton" aria-label="Loading posts" role="status">
        {[0, 1, 2].map(item => <div className="reddit-skeleton-card" key={item}>
            <div className="reddit-skeleton-line reddit-skeleton-author" />
            <div className="reddit-skeleton-line reddit-skeleton-title" />
            <div className="reddit-skeleton-line reddit-skeleton-copy" />
            <div className="reddit-skeleton-line reddit-skeleton-copy short" />
        </div>)}
    </div>
);

const CheetChatEmptyState = ({ text }) => (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '80px 24px', textAlign: 'center' }}>
        <CheetChatLogo hideTextOnMobile={false} style={{ marginBottom: 16, transform: 'scale(1.2)' }} />
        <p style={{ fontSize: 20, fontWeight: 800, marginBottom: 8 }}>Nothing here yet</p>
        <p style={{ fontSize: 14, color: '#71767b' }}>{text}</p>
    </div>
);

const TweetAction = ({ icon, count, onClick, active, activeColor, hoverColor, hoverBg }) => (
    <button onClick={e => { e.stopPropagation(); onClick && onClick(); }}
        style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 10px', borderRadius: 9999, background: 'transparent', border: 'none', cursor: 'pointer', color: '#71767b', transition: 'all 0.15s' }}
        onMouseEnter={e => { e.currentTarget.style.background = hoverBg || 'rgba(29,155,240,0.1)'; e.currentTarget.style.color = hoverColor || '#ff6a3d'; }}
        onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = active && activeColor ? activeColor : '#71767b'; }}
    >
        <span style={active && activeColor ? { color: activeColor } : {}}>{icon}</span>
        {count > 0 && <span style={{ fontSize: 13, fontWeight: 500, color: active && activeColor ? activeColor : 'inherit' }}>{fmtCount(count)}</span>}
    </button>
);

const CheetChatComposer = ({ avatar, caption, setCaption, media, setMedia, preview, fileRef, posting, onSubmit, premiumTier = 0, onUpgrade, earnByDefault = false, defaultArticleMode = false }) => {
    const limits = getPremiumLimits(premiumTier);
    const [format, setFormat] = useState(defaultArticleMode && premiumTier >= 2 ? 'article' : 'post');
    const [title, setTitle] = useState('');
    const [linkUrl, setLinkUrl] = useState('');
    const [pollOptions, setPollOptions] = useState(['', '']);
    const [mediaDuration, setMediaDuration] = useState(0);
    const [showProCamera, setShowProCamera] = useState(false);
    const articleMode = format === 'article';
    useEffect(() => { setFormat(defaultArticleMode && premiumTier >= 2 ? 'article' : 'post'); }, [defaultArticleMode]);
    const maxChars = articleMode ? limits.articleCharacters : 1000;
    const remaining = maxChars - caption.length;
    const progress = Math.min((caption.length / maxChars) * 100, 100);
    const isOverLimit = remaining < 0;
    const hasRequiredContent = format === 'link' ? Boolean(title.trim() && linkUrl.trim())
        : format === 'poll' ? Boolean(title.trim() && pollOptions.filter(option => option.trim()).length >= 2)
            : Boolean(caption.trim() || media.length > 0 || title.trim());
    const canPost = hasRequiredContent && !isOverLimit;
    const circumference = 2 * Math.PI * 9;
    const dashOffset = circumference - (progress / 100) * circumference;

    return (
        <div style={{ display: 'flex', gap: 12 }}>
            <img src={avatar} alt="" style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover', flexShrink: 0, marginTop: 4 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
                <input value={title} onChange={e => setTitle(e.target.value.slice(0, 200))} placeholder={articleMode ? 'Article title' : format === 'link' ? 'Link title' : format === 'poll' ? 'Ask a question' : 'Post title (optional)'} className="mb-2 w-full border-0 border-b border-white/10 bg-transparent pb-2 text-xl font-black text-white outline-none" />
                {format === 'link' && <input type="url" value={linkUrl} onChange={e => setLinkUrl(e.target.value)} placeholder="https://example.com/article" className="mb-2 w-full rounded-xl border border-[#27333b] bg-black/30 px-3 py-3 text-sm text-white outline-none focus:border-[#ff6a3d]" />}
                <textarea
                    id="tweet-composer"
                    value={caption}
                    onChange={e => setCaption(e.target.value)}
                    placeholder={articleMode ? `Write your story. Up to ${limits.articleCharacters.toLocaleString()} characters.` : format === 'link' ? 'Add context to this link (optional)…' : format === 'poll' ? 'Add details for your poll (optional)…' : 'What would you like to share?'}
                    rows={caption ? Math.min(24, Math.max(3, Math.ceil(caption.length / 50))) : articleMode ? 8 : 3}
                    style={{ width: '100%', background: 'transparent', border: 'none', outline: 'none', resize: 'vertical', minHeight: articleMode ? 220 : 64, maxHeight: 560, overflowY: 'auto', fontSize: articleMode ? 16 : 20, color: '#e7e9ea', lineHeight: 1.7, fontFamily: 'inherit' }}
                />
                {format === 'poll' && <div className="mt-3 space-y-2 rounded-2xl border border-[#27333b] bg-[#101820] p-3">
                    {pollOptions.map((option, index) => <div key={index} className="flex gap-2"><input value={option} onChange={event => setPollOptions(items => items.map((item, itemIndex) => itemIndex === index ? event.target.value.slice(0, 100) : item))} placeholder={`Option ${index + 1}`} className="flex-1 rounded-xl border border-[#333639] bg-black px-3 py-2 text-sm text-white outline-none focus:border-[#ff6a3d]" />{index > 1 && <button type="button" onClick={() => setPollOptions(items => items.filter((_, itemIndex) => itemIndex !== index))} className="text-[#71767b] hover:text-red-400" aria-label={`Remove option ${index + 1}`}><XMarkIcon className="h-5 w-5" /></button>}</div>)}
                    {pollOptions.length < 4 && <button type="button" onClick={() => setPollOptions(items => [...items, ''])} className="text-sm font-semibold text-[#ff6a3d]">+ Add option</button>}
                </div>}
                {preview.length > 0 && ['post', 'article'].includes(format) && (
                    <div className={`mt-3 grid gap-1 overflow-hidden rounded-2xl border border-[#27333b] ${preview.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                        {preview.map((src, index) => <div key={src} className="relative min-h-32 bg-black">
                            {media[index]?.type.startsWith('video/') ? <video src={src} controls className="h-full max-h-72 w-full object-contain" /> : <img src={src} alt={`Selected ${index + 1}`} className="h-full max-h-72 w-full object-cover" />}
                            <button type="button" onClick={() => { setMedia(items => items.filter((_, itemIndex) => itemIndex !== index)); if (fileRef.current) fileRef.current.value = ''; }} className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/75 text-white"><XMarkIcon className="h-4 w-4" /></button>
                            {preview.length > 1 && <span className="absolute bottom-2 left-2 rounded-full bg-black/70 px-2 py-1 text-[10px] font-bold text-white">{index + 1}/{preview.length}</span>}
                        </div>)}
                    </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, paddingTop: 12, borderTop: '1px solid #27333b' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                        <input ref={fileRef} type="file" accept="image/*,video/*" multiple style={{ display: 'none' }} onChange={async e => {
                            const selected = Array.from(e.target.files || []);
                            if (selected.length > 4) { alert('You can select up to four photos in one post.'); e.target.value = ''; return; }
                            if (selected.length > 1 && selected.some(file => !file.type.startsWith('image/'))) { alert('Multiple selection supports photos only. Upload a video separately.'); e.target.value = ''; return; }
                            const videoFile = selected.find(file => file.type.startsWith('video/'));
                            const duration = videoFile ? await readVideoDuration(videoFile) : 0;
                            if (duration > limits.feedVideoSeconds) { e.target.value = ''; onUpgrade('video'); return; }
                            setMediaDuration(duration);
                            setMedia(selected);
                        }} />
                        {['post', 'article'].includes(format) && <button onClick={() => fileRef.current && fileRef.current.click()} title="Add photos or video"
                            style={{ padding: 8, borderRadius: '50%', background: 'transparent', border: 'none', cursor: 'pointer', color: '#ff6a3d' }}
                            onMouseEnter={e => e.currentTarget.style.background = 'rgba(29,155,240,0.1)'}
                            onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                            <PhotoIcon style={{ width: 20, height: 20 }} />
                        </button>}
                        {['post', 'article'].includes(format) && <button type="button" onClick={() => setShowProCamera(true)} title="Pro Camera" className="rounded-full p-2 text-[#ff6a3d] hover:bg-blue-500/10">
                            <CameraIcon className="h-5 w-5" />
                        </button>}
                        <div className="flex flex-wrap gap-1 rounded-xl bg-black/30 p-1" role="group" aria-label="Post format">
                            {['post', 'link', 'poll', 'article'].map(item => <button key={item} type="button" onClick={() => { if (item === 'article' && premiumTier < 2) { onUpgrade('article'); return; } setFormat(item); if (['link', 'poll'].includes(item)) { setMedia([]); setMediaDuration(0); if (fileRef.current) fileRef.current.value = ''; } }} className={`rounded-lg px-2 py-1.5 text-[11px] font-bold capitalize ${format === item ? 'bg-[#ff6a3d] text-white' : 'text-gray-400 hover:bg-white/10'}`}>{item === 'post' ? 'Post' : item === 'article' ? 'Article' : item}</button>)}
                        </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        {caption.length > 0 && !articleMode && (
                            <svg width="24" height="24" style={{ transform: 'rotate(-90deg)' }}>
                                <circle cx="12" cy="12" r="9" fill="none" stroke="#27333b" strokeWidth="2" />
                                <circle cx="12" cy="12" r="9" fill="none"
                                    stroke={isOverLimit ? '#f4212e' : remaining < 20 ? '#ffd400' : '#ff6a3d'}
                                    strokeWidth="2" strokeDasharray={circumference} strokeDashoffset={dashOffset}
                                    strokeLinecap="round" style={{ transition: 'stroke-dashoffset 0.2s' }} />
                                {remaining < 20 && <text x="12" y="16" textAnchor="middle" fontSize="8" fill={isOverLimit ? '#f4212e' : '#71767b'} style={{ transform: 'rotate(90deg)', transformOrigin: '12px 12px' }}>{remaining}</text>}
                            </svg>
                        )}
                        <div style={{ width: 1, height: 24, background: '#27333b' }} />
                        <button onClick={async () => { const normalizedLink = linkUrl.trim() && !/^[a-z][a-z\d+.-]*:/i.test(linkUrl.trim()) ? `https://${linkUrl.trim()}` : linkUrl.trim(); const posted = await onSubmit({ postKind: articleMode ? 'article' : format === 'link' || format === 'poll' ? format : defaultArticleMode ? 'news_post' : 'standard', postTitle: title, articleTitle: articleMode ? title : '', linkUrl: normalizedLink, pollOptions: pollOptions.filter(option => option.trim()), isMonetized: Boolean(premiumTier >= 3 && earnByDefault), mediaDuration }); if (posted) { setTitle(''); setLinkUrl(''); setPollOptions(['', '']); } }} disabled={posting || !canPost}
                            style={{ padding: '6px 16px', borderRadius: 9999, fontWeight: 700, fontSize: 14, border: 'none', cursor: canPost ? 'pointer' : 'not-allowed', background: canPost ? '#ff6a3d' : '#0f4f6e', color: canPost ? '#fff' : '#71767b', transition: 'background 0.15s' }}>
                            {posting ? 'Posting…' : 'Post'}
                        </button>
                    </div>
                </div>
                {showProCamera && <ProCameraStudio onClose={() => setShowProCamera(false)} onCapture={file => setMedia([file])} />}
            </div>
        </div>
    );
};

const CommunityComposer = ({ avatar, caption, setCaption, pollOptions, setPollOptions, posting, onSubmit }) => {
    const [pollOpen, setPollOpen] = useState(false);
    const updateOption = (index, value) => setPollOptions(items => items.map((item, i) => i === index ? value : item));
    const validOptions = pollOptions.filter(item => item.trim()).length;
    return <div className="border-b border-[#27333b] bg-gradient-to-b from-[#0b1721] to-black px-4 py-4">
        <div className="mb-3 flex items-center gap-2 text-sm font-bold text-[#ff6a3d]"><UsersIcon className="h-5 w-5" />Create a community post</div>
        <div className="flex gap-3"><img src={avatar} alt="" className="h-10 w-10 rounded-full object-cover" /><div className="min-w-0 flex-1">
            <textarea value={caption} onChange={e => setCaption(e.target.value.slice(0, 1000))} rows={3} placeholder="Share an update with your community…" className="w-full resize-none bg-transparent text-lg text-white outline-none placeholder:text-[#71767b]" />
            {pollOpen && <div className="mt-3 space-y-2 rounded-2xl border border-[#27333b] bg-[#101820] p-3">
                <p className="text-xs font-bold uppercase tracking-wide text-[#71767b]">Poll options</p>
                {pollOptions.map((option, index) => <div key={index} className="flex gap-2"><input value={option} onChange={e => updateOption(index, e.target.value.slice(0, 100))} placeholder={`Option ${index + 1}`} className="flex-1 rounded-xl border border-[#333639] bg-black px-3 py-2 text-sm text-white outline-none focus:border-[#ff6a3d]" />{index > 1 && <button onClick={() => setPollOptions(items => items.filter((_, i) => i !== index))} className="text-[#71767b] hover:text-red-400"><XMarkIcon className="h-5 w-5" /></button>}</div>)}
                {pollOptions.length < 4 && <button onClick={() => setPollOptions(items => [...items, ''])} className="text-sm font-semibold text-[#ff6a3d]">+ Add option</button>}
            </div>}
            <div className="mt-3 flex items-center justify-between border-t border-[#27333b] pt-3"><button onClick={() => { setPollOpen(v => !v); if (pollOpen) setPollOptions(['', '']); }} className={`flex items-center gap-2 rounded-full px-3 py-2 text-sm font-bold ${pollOpen ? 'bg-[#ff6a3d]/15 text-[#ff6a3d]' : 'text-[#71767b] hover:bg-white/5'}`}><ChartBarIcon className="h-5 w-5" />Poll</button><button onClick={onSubmit} disabled={posting || !caption.trim() || (pollOpen && validOptions < 2)} className="rounded-full bg-[#ff6a3d] px-5 py-2 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-40">{posting ? 'Publishing…' : 'Publish'}</button></div>
        </div></div>
    </div>;
};

const PostEditDialog = ({ post, onClose, onSave, busy }) => {
    const [caption, setCaption] = useState(post.caption || '');
    const [files, setFiles] = useState([]);
    const [removeMedia, setRemoveMedia] = useState(false);
    const inputRef = useRef(null);
    const existingMedia = post.mediaItems?.length ? post.mediaItems : (post.mediaUrl ? [{ url: post.mediaUrl, type: post.mediaType || 'image' }] : []);
    const selectPhotos = event => {
        const selected = Array.from(event.target.files || []);
        event.target.value = '';
        if (selected.length > 4 || selected.some(file => !file.type.startsWith('image/'))) {
            alert('Choose up to four photos.');
            return;
        }
        setFiles(selected);
        setRemoveMedia(false);
    };
    return <div className="fixed inset-0 z-[190] flex items-center justify-center bg-black/80 p-4" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
        <form onSubmit={event => { event.preventDefault(); onSave(post, caption, files, removeMedia); }} className="w-full max-w-xl rounded-3xl border border-white/10 bg-[#101820] p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-black text-white">Edit your post</h2><button type="button" onClick={onClose} className="rounded-full p-2 text-gray-400 hover:bg-white/10" aria-label="Close">✕</button></div>
            <textarea autoFocus value={caption} onChange={event => setCaption(event.target.value)} maxLength={post.postKind === 'article' ? 50000 : 1000} rows={5} placeholder="Write your post…" className="w-full resize-y rounded-2xl border border-white/10 bg-black/30 p-3 text-sm leading-6 text-white outline-none focus:border-[#ff6a3d]" />
            {existingMedia.length > 0 && <div className="mt-3 grid grid-cols-2 gap-2">{existingMedia.map((item, index) => <img key={`${item.url}-${index}`} src={item.url} alt={`Current post photo ${index + 1}`} className="max-h-40 w-full rounded-xl object-cover" />)}</div>}
            <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/gif,image/webp" multiple hidden onChange={selectPhotos} />
            <div className="mt-3 flex flex-wrap items-center gap-3"><button type="button" onClick={() => inputRef.current?.click()} className="rounded-full bg-white/10 px-4 py-2 text-xs font-bold text-white">{files.length ? `${files.length} replacement photo(s) selected` : 'Replace photos'}</button>{files.length > 0 && <button type="button" onClick={() => setFiles([])} className="text-xs font-semibold text-gray-400">Cancel replacement</button>}{existingMedia.length > 0 && <label className="flex items-center gap-2 text-xs text-gray-300"><input type="checkbox" checked={removeMedia} onChange={event => setRemoveMedia(event.target.checked)} />Remove current photos</label>}</div>
            <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={onClose} className="rounded-full px-4 py-2 text-sm font-bold text-gray-300 hover:bg-white/5">Cancel</button><button type="submit" disabled={busy} className="rounded-full bg-[#ff6a3d] px-5 py-2 text-sm font-black text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save changes'}</button></div>
        </form>
    </div>;
};

const TweetCard = ({ post, currentUser, token, onLike, onRetweet, onShare, onShareToChat, onDelete, onEdited, onFollow, onOpenProfile, onPollVote }) => {
    const autoplayVideos = currentUser?.uiPreferences?.socialAutoplayVideos ?? localStorage.getItem('social_autoplay_videos') === '1';
    const mutedVideos = currentUser?.uiPreferences?.socialMutedVideos ?? localStorage.getItem('social_muted_videos') !== '0';
    const [commentsOpen, setCommentsOpen] = useState(false);
    const [comments, setComments] = useState([]);
    const [commentsLoading, setCommentsLoading] = useState(false);
    const [commentSort, setCommentSort] = useState('best');
    const [comment, setComment] = useState('');
    const [commentMedia, setCommentMedia] = useState(null);
    const [commentMediaBusy, setCommentMediaBusy] = useState(false);
    const [showCommentEmoji, setShowCommentEmoji] = useState(false);
    const [showCommentGifs, setShowCommentGifs] = useState(false);
    const [commentGifQuery, setCommentGifQuery] = useState('trending');
    const [commentGifs, setCommentGifs] = useState([]);
    const [commentGifsBusy, setCommentGifsBusy] = useState(false);
    const commentImageInput = useRef(null);
    const [submitting, setSubmitting] = useState(false);
    const [showRetweetMenu, setShowRetweetMenu] = useState(false);
    const [showMenu, setShowMenu] = useState(false);
    const [zoomedMedia, setZoomedMedia] = useState(null);
    const [bookmarked, setBookmarked] = useState(false);
    const [hovered, setHovered] = useState(false);
    const [showShare, setShowShare] = useState(false);
    const [editOpen, setEditOpen] = useState(false);
    const [editBusy, setEditBusy] = useState(false);
    const menuRef = useRef(null);
    const rtMenuRef = useRef(null);
    const displayPost = post.isRetweet && post.originalPost ? post.originalPost : post;
    const reportPost = async () => {
        const reason = window.prompt('Report reason', 'Adult or inappropriate photo/video');
        if (!reason) return;
        try {
            const { data } = await axios.post(`/api/social/posts/${displayPost.id}/report`, { reason }, { headers: authHeaders(token) });
            alert(data.message || 'Report submitted');
        } catch (error) { alert(error.response?.data?.error || 'Could not submit report'); }
        setShowMenu(false);
    };

    const fetchComments = async () => {
        setCommentsLoading(true);
        try { const res = await axios.get('/api/social/posts/' + post.id + '/comments'); setComments(Array.isArray(res.data) ? res.data : []); } catch { }
        finally { setCommentsLoading(false); }
    };
    const submitComment = async (e) => {
        e.preventDefault();
        if (!comment.trim() && !commentMedia) return;
        setSubmitting(true);
        try {
            await axios.post('/api/social/posts/' + post.id + '/comments', {
                content: comment, mediaUrl: commentMedia?.mediaUrl, mediaType: commentMedia?.mediaType,
            }, { headers: authHeaders(token) });
            setComment(''); setCommentMedia(null); fetchComments();
        } catch (error) { alert(error.response?.data?.error || 'Could not post comment'); }
        finally { setSubmitting(false); }
    };
    const uploadCommentImage = async event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        const form = new FormData(); form.append('file', file);
        setCommentMediaBusy(true);
        try {
            const { data } = await axios.post('/api/social/comments/media', form, { headers: authHeaders(token) });
            setCommentMedia(data);
        } catch (error) { alert(error.response?.data?.error || 'Could not upload image'); }
        finally { setCommentMediaBusy(false); }
    };
    const loadCommentGifs = async (query = commentGifQuery) => {
        setCommentGifsBusy(true);
        try {
            const { data } = await axios.get('/api/gifs', { params: { q: query || 'trending' } });
            setCommentGifs(Array.isArray(data.gifs) ? data.gifs : []);
        } catch { setCommentGifs([]); }
        finally { setCommentGifsBusy(false); }
    };
    const handleReplyToComment = async (commentId, content) => {
        await axios.post('/api/social/comments/' + commentId + '/replies', { content }, { headers: authHeaders(token) });
        await fetchComments();
    };
    const handleCommentVote = async (commentId, vote) => {
        const { data } = await axios.post(`/api/social/comments/${commentId}/vote`, { vote }, { headers: authHeaders(token) });
        const updateVotes = items => items.map(item => item.id === commentId
            ? { ...item, ...data }
            : { ...item, replies: updateVotes(item.replies || []) });
        setComments(current => updateVotes(current));
        return data;
    };
    const savePostEdit = async (editedPost, captionValue, files, removeMedia) => {
        setEditBusy(true);
        const form = new FormData();
        form.append('caption', captionValue);
        if (files.length || removeMedia) form.append('replaceMedia', 'true');
        files.forEach(file => form.append('media', file));
        try {
            const { data } = await axios.put(`/api/social/posts/${editedPost.id}`, form, {
                headers: { ...authHeaders(token), 'Content-Type': 'multipart/form-data' },
            });
            onEdited?.(data);
            setEditOpen(false);
        } catch (error) { alert(error.response?.data?.error || 'Could not update post'); }
        finally { setEditBusy(false); }
    };
    const handleDeleteComment = async (commentId) => {
        if (!window.confirm('Delete this comment?')) return;
        try { await axios.delete('/api/social/comments/' + commentId, { headers: authHeaders(token) }); fetchComments(); } catch { }
    };
    const handleEditComment = async (commentId, content) => {
        try {
            await axios.patch('/api/social/comments/' + commentId, { content }, { headers: authHeaders(token) });
            await fetchComments();
        } catch (error) {
            alert(error.response?.data?.error || 'Could not edit comment');
            throw error;
        }
    };

    useEffect(() => {
        const handle = (e) => {
            if (menuRef.current && !menuRef.current.contains(e.target)) setShowMenu(false);
            if (rtMenuRef.current && !rtMenuRef.current.contains(e.target)) setShowRetweetMenu(false);
        };
        document.addEventListener('mousedown', handle);
        return () => document.removeEventListener('mousedown', handle);
    }, []);

    const authorId = displayPost.user && displayPost.user.id ? displayPost.user.id : post.user.id;
    const authorAvatar = (displayPost.user && displayPost.user.avatar) ? displayPost.user.avatar : post.user.avatar;
    const authorName = (displayPost.user && displayPost.user.username) ? displayPost.user.username : post.user.username;
    const authorHandle = '@' + (authorName || '').toLowerCase().replace(/\s+/g, '_');
    const postCaption = displayPost.caption || post.caption;
    const postMedia = displayPost.mediaUrl || post.mediaUrl;
    const postMediaType = displayPost.mediaType || post.mediaType;
    const postMediaItems = displayPost.mediaItems?.length ? displayPost.mediaItems : (postMedia ? [{ url: postMedia, type: postMediaType }] : []);
    const postDate = displayPost.createdAt || post.createdAt;
    const visibleCommentCount = commentsOpen ? countThreadComments(comments) : (post.commentsCount || 0);
    const sortedComments = [...comments].sort((first, second) => commentSort === 'best'
        ? (second.score || 0) - (first.score || 0) || new Date(second.createdAt) - new Date(first.createdAt)
        : new Date(second.createdAt) - new Date(first.createdAt));

    return (
        <article
            style={{ display: 'flex', gap: 12, padding: '12px 16px', borderBottom: '1px solid #27333b', cursor: 'pointer', background: hovered ? 'rgba(255,255,255,0.03)' : 'transparent', transition: 'background 0.15s' }}
            onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
        >
            <button onClick={() => onOpenProfile(authorId)} style={{ flexShrink: 0, marginTop: 2, border: 'none', background: 'transparent', cursor: 'pointer' }}>
                <img src={authorAvatar} alt="" style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover' }} />
            </button>
            <div style={{ flex: 1, minWidth: 0 }}>
                {post.isRetweet && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#71767b', marginBottom: 4 }}>
                        <ArrowPathRoundedSquareIcon style={{ width: 14, height: 14 }} />
                        <button onClick={() => onOpenProfile(post.user.id)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#71767b', fontWeight: 700, fontSize: 12 }}>
                            {post.user.id === (currentUser && currentUser.id) ? 'You' : post.user.username}
                        </button>
                        <span>reposted</span>
                    </div>
                )}
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                        <button onClick={() => onOpenProfile(authorId)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#e7e9ea', fontWeight: 700, fontSize: 14 }}>{authorName}</button><VerifiedBadge premium={displayPost.user?.isVerified} />
                        <span style={{ fontSize: 14, color: '#71767b' }}>{authorHandle}</span>
                        <span style={{ color: '#71767b' }}>·</span>
                        <span style={{ fontSize: 14, color: '#71767b', whiteSpace: 'nowrap' }}>{formatDate(postDate)}</span>
                    </div>
                    <div ref={menuRef} style={{ position: 'relative', flexShrink: 0 }}>
                        <button onClick={() => setShowMenu(s => !s)} style={{ padding: 6, borderRadius: '50%', background: 'transparent', border: 'none', cursor: 'pointer', color: '#71767b' }}
                            onMouseEnter={e => { e.currentTarget.style.background = 'rgba(29,155,240,0.1)'; e.currentTarget.style.color = '#ff6a3d'; }}
                            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#71767b'; }}>
                            <EllipsisHorizontalIcon style={{ width: 20, height: 20 }} />
                        </button>
                        {showMenu && (
                            <div style={{ position: 'absolute', right: 0, top: 32, background: '#000', border: '1px solid #27333b', borderRadius: 16, boxShadow: '0 8px 32px rgba(0,0,0,0.8)', zIndex: 50, minWidth: 220, padding: '4px 0', overflow: 'hidden' }}>
                                {authorId !== (currentUser && currentUser.id) && (
                                    <button onClick={() => { onFollow(); setShowMenu(false); }} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', background: 'transparent', border: 'none', cursor: 'pointer', color: '#e7e9ea', fontSize: 14, fontWeight: 700, textAlign: 'left' }}
                                        onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
                                        onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                                        <UserPlusIcon style={{ width: 20, height: 20 }} />
                                        {post.user.isFollowing ? 'Unfollow' : 'Follow'} @{authorHandle.slice(1)}
                                    </button>
                                )}
                                {post.canDelete && String(authorId) === String(currentUser?.id) && !post.isRetweet && (
                                    <button onClick={() => { setEditOpen(true); setShowMenu(false); }} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', background: 'transparent', border: 'none', cursor: 'pointer', color: '#e7e9ea', fontSize: 14, fontWeight: 700, textAlign: 'left' }}
                                        onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
                                        onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                                        <PencilIcon style={{ width: 20, height: 20 }} />Edit post and photos
                                    </button>
                                )}
                                {post.canDelete && (
                                    <button onClick={() => { onDelete(); setShowMenu(false); }} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', background: 'transparent', border: 'none', cursor: 'pointer', color: '#f4212e', fontSize: 14, fontWeight: 700, textAlign: 'left' }}
                                        onMouseEnter={e => e.currentTarget.style.background = 'rgba(244,33,46,0.1)'}
                                        onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                                        <TrashIcon style={{ width: 20, height: 20 }} />Delete post
                                    </button>
                                )}
                                {authorId !== currentUser?.id && postMediaItems.length > 0 && (
                                    <button onClick={reportPost} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', background: 'transparent', border: 'none', cursor: 'pointer', color: '#f4212e', fontSize: 14, fontWeight: 700, textAlign: 'left' }}>
                                        <span aria-hidden="true">⚑</span> Report photo/video
                                    </button>
                                )}
                                <button onClick={() => { navigator.clipboard && navigator.clipboard.writeText(`${window.location.origin}/posts/${encodeURIComponent(post.id)}`); setShowMenu(false); }} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', background: 'transparent', border: 'none', cursor: 'pointer', color: '#e7e9ea', fontSize: 14, textAlign: 'left' }}
                                    onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
                                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                                    <LinkIcon style={{ width: 20, height: 20 }} />Copy link
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                {(displayPost.title || displayPost.articleTitle) && <div className="mt-3 rounded-2xl border border-blue-500/20 bg-blue-500/10 p-4"><span className="text-[10px] font-black uppercase tracking-widest text-blue-400">{displayPost.postKind === 'link' ? 'Link' : displayPost.postKind === 'poll' ? 'Poll' : displayPost.postKind === 'article' ? 'News & Article' : 'Post'}</span><h2 className="mt-1 text-xl font-black text-white">{displayPost.title || displayPost.articleTitle}</h2></div>}
                {displayPost.linkUrl && getSafeWebsiteUrl(displayPost.linkUrl) && <a href={getSafeWebsiteUrl(displayPost.linkUrl)} target="_blank" rel="noopener noreferrer" className="mt-3 block rounded-2xl border border-[#27333b] bg-[#101820] p-4 transition hover:border-[#ff6a3d]/60"><span className="text-xs font-semibold text-[#8b98a5]">{new URL(getSafeWebsiteUrl(displayPost.linkUrl)).hostname}</span><p className="mt-1 break-all text-sm font-semibold text-[#ff9875]">{displayPost.linkUrl}</p></a>}
                {postCaption && <p data-user-content style={{ marginTop: 4, fontSize: 15, lineHeight: 1.65, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#e7e9ea' }}><LinkifiedText>{postCaption}</LinkifiedText></p>}

                {displayPost.poll && <div className="mt-3 space-y-2 rounded-2xl border border-[#27333b] bg-[#0b1117] p-3">
                    {displayPost.poll.options.map((option, index) => { const count = displayPost.poll.counts[index] || 0; const pct = displayPost.poll.totalVotes ? Math.round(count * 100 / displayPost.poll.totalVotes) : 0; const selected = displayPost.poll.selectedOption === index; return <button key={index} onClick={() => onPollVote?.(index)} className={`relative w-full overflow-hidden rounded-xl border px-3 py-2.5 text-left text-sm font-semibold ${selected ? 'border-[#ff6a3d] text-white' : 'border-[#333639] text-[#e7e9ea]'}`}><span className="absolute inset-y-0 left-0 bg-[#ff6a3d]/20 transition-all" style={{ width: `${pct}%` }} /><span className="relative flex justify-between gap-3"><span>{option}</span><span className="text-[#8b98a5]">{pct}%</span></span></button>; })}
                    <p className="px-1 text-xs text-[#71767b]">{displayPost.poll.totalVotes} vote{displayPost.poll.totalVotes === 1 ? '' : 's'} · vote can be changed</p>
                </div>}

                {postMediaItems.length > 0 && (
                    <div className={`mt-3 grid max-h-[520px] gap-0.5 overflow-hidden rounded-2xl border border-[#27333b] ${postMediaItems.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                        {postMediaItems.map((item, index) => item.type === 'video' ? (
                            <FeedVideo key={`${item.url}-${index}`} src={item.url} multi={postMediaItems.length > 1} muted={mutedVideos} autoplay={autoplayVideos} onOpen={() => setZoomedMedia({ src: item.url, type: 'video' })} />
                        ) : (
                            <img key={`${item.url}-${index}`} src={item.url} alt={`Post media ${index + 1}`} style={{ width: '100%', height: postMediaItems.length > 1 ? 255 : 'auto', maxHeight: 500, objectFit: 'cover', cursor: 'pointer', display: 'block' }} onError={event => { event.currentTarget.style.display = 'none'; }} onClick={() => setZoomedMedia({ src: item.url, type: 'image' })} />
                        ))}
                    </div>
                )}

                {/* Action bar */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, marginLeft: -8 }}>
                    <TweetAction icon={<ChatBubbleOvalLeftIcon style={{ width: 20, height: 20 }} />} count={visibleCommentCount} onClick={() => { setCommentsOpen(p => !p); if (!commentsOpen) fetchComments(); }} hoverColor="#ff6a3d" hoverBg="rgba(29,155,240,0.1)" />
                    <div ref={rtMenuRef} style={{ position: 'relative' }}>
                        <TweetAction
                            icon={post.isRetweeted ? <RetweetSolidIcon style={{ width: 20, height: 20, color: '#00ba7c' }} /> : <ArrowPathRoundedSquareIcon style={{ width: 20, height: 20 }} />}
                            count={post.retweetCount} active={post.isRetweeted} activeColor="#00ba7c"
                            onClick={() => setShowRetweetMenu(s => !s)} hoverColor="#00ba7c" hoverBg="rgba(0,186,124,0.1)" />
                        {showRetweetMenu && (
                            <div style={{ position: 'absolute', bottom: 40, left: 0, background: '#000', border: '1px solid #27333b', borderRadius: 16, boxShadow: '0 8px 32px rgba(0,0,0,0.8)', zIndex: 50, minWidth: 200, padding: '4px 0' }}>
                                <button onClick={() => { onRetweet(); setShowRetweetMenu(false); }} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', background: 'transparent', border: 'none', cursor: 'pointer', color: '#e7e9ea', fontSize: 14, fontWeight: 700, textAlign: 'left' }}
                                    onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
                                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                                    <ArrowPathRoundedSquareIcon style={{ width: 20, height: 20 }} />{post.isRetweeted ? 'Undo repost' : 'Repost'}
                                </button>
                                <button onClick={() => setShowRetweetMenu(false)} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', background: 'transparent', border: 'none', cursor: 'pointer', color: '#e7e9ea', fontSize: 14, textAlign: 'left' }}
                                    onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
                                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                                    <PencilIcon style={{ width: 20, height: 20 }} />Quote
                                </button>
                            </div>
                        )}
                    </div>
                    <TweetAction
                        icon={post.isLiked ? <HeartSolidIcon style={{ width: 20, height: 20, color: '#f91880' }} /> : <HeartIcon style={{ width: 20, height: 20 }} />}
                        count={post.likesCount} active={post.isLiked} activeColor="#f91880" onClick={onLike} hoverColor="#f91880" hoverBg="rgba(249,24,128,0.1)" />
                    <TweetAction
                        icon={bookmarked ? <BookmarkSolidIcon style={{ width: 20, height: 20, color: '#ff6a3d' }} /> : <BookmarkIcon style={{ width: 20, height: 20 }} />}
                        active={bookmarked} activeColor="#ff6a3d" onClick={() => setBookmarked(b => !b)} hoverColor="#ff6a3d" hoverBg="rgba(29,155,240,0.1)" />
                    <TweetAction icon={<ShareIcon style={{ width: 20, height: 20 }} />} count={post.shareCount} onClick={() => setShowShare(true)} hoverColor="#ff6a3d" hoverBg="rgba(29,155,240,0.1)" />
                </div>

                {commentsOpen && (
                    <section className="mt-4 overflow-hidden rounded-2xl border border-[#27333b] bg-[#0c1014]">
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#27333b] px-4 py-3">
                            <div>
                                <h3 className="text-sm font-extrabold text-[#e7e9ea]">Comments</h3>
                                <p className="mt-0.5 text-[11px] text-[#71767b]">{visibleCommentCount} comments</p>
                            </div>
                            <div className="flex items-center rounded-full border border-white/[0.07] bg-black/30 p-1" aria-label="Sort comments">
                                {[['best', 'Top'], ['new', 'New']].map(([value, label]) => (
                                    <button key={value} type="button" onClick={() => setCommentSort(value)} className={`rounded-full px-3 py-1.5 text-[11px] font-bold transition ${commentSort === value ? 'bg-white/10 text-white' : 'text-gray-500 hover:text-gray-300'}`}>
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <form onSubmit={submitComment} className="border-b border-[#27333b] px-3 py-3 sm:px-4">
                            {commentMedia && <div className="relative mb-2 inline-block"><img src={commentMedia.mediaUrl} alt="Comment attachment preview" className="max-h-36 max-w-48 rounded-xl object-cover" /><button type="button" onClick={() => setCommentMedia(null)} aria-label="Remove attachment" className="absolute -right-2 -top-2 rounded-full bg-black p-1 text-white"><XMarkIcon className="h-4 w-4" /></button></div>}
                            <div className="flex items-center gap-2.5">
                            <img src={currentUser?.avatar || '/default-avatar.png'} alt="" className="h-9 w-9 shrink-0 rounded-full border border-white/10 object-cover" />
                            <input value={comment} onChange={event => setComment(event.target.value)} maxLength={1000} placeholder="Write a comment…"
                                className="min-w-0 flex-1 rounded-xl border border-white/[0.07] bg-[#151a20] px-3.5 py-2.5 text-sm text-white outline-none placeholder:text-gray-600 focus:border-orange-400/50" />
                            <button type="button" title="Add emoji" aria-label="Add emoji" onClick={() => { setShowCommentEmoji(value => !value); setShowCommentGifs(false); }} className="rounded-lg p-2 text-lg hover:bg-white/10">😊</button>
                            <button type="button" title="Add image" aria-label="Add image" disabled={commentMediaBusy} onClick={() => commentImageInput.current?.click()} className="rounded-lg p-2 text-gray-300 hover:bg-white/10 disabled:opacity-50"><PhotoIcon className="h-5 w-5" /></button>
                            <input ref={commentImageInput} type="file" accept="image/jpeg,image/png,image/gif,image/webp" hidden onChange={uploadCommentImage} />
                            <button type="button" title="Add GIF" aria-label="Add GIF" onClick={() => { const opening = !showCommentGifs; setShowCommentGifs(opening); setShowCommentEmoji(false); if (opening) loadCommentGifs('trending'); }} className="rounded-lg px-2 py-2 text-xs font-black text-gray-300 hover:bg-white/10">GIF</button>
                            <button type="submit" disabled={submitting || commentMediaBusy || (!comment.trim() && !commentMedia)} className="shrink-0 rounded-xl bg-orange-500 px-3.5 py-2.5 text-xs font-extrabold text-white transition hover:bg-orange-400 disabled:cursor-not-allowed disabled:opacity-40">
                                {submitting ? 'Posting…' : 'Post'}
                            </button>
                            </div>
                            {showCommentEmoji && <div className="mt-2 flex flex-wrap gap-1 rounded-xl border border-white/10 bg-[#151a20] p-2">{['😀','😂','🥰','😍','😊','😭','😮','😎','🤔','🙏','👏','🔥','❤️','💯','🎉','✨','👍','👎'].map(emoji => <button key={emoji} type="button" onClick={() => setComment(value => (value + emoji).slice(0, 1000))} className="rounded-lg p-1.5 text-xl hover:bg-white/10">{emoji}</button>)}</div>}
                            {showCommentGifs && <div className="mt-2 rounded-xl border border-white/10 bg-[#151a20] p-2"><form onSubmit={event => { event.preventDefault(); loadCommentGifs(commentGifQuery); }} className="mb-2 flex gap-2"><input value={commentGifQuery} onChange={event => setCommentGifQuery(event.target.value)} placeholder="Search GIFs" className="min-w-0 flex-1 rounded-lg bg-black/40 px-3 py-2 text-sm text-white outline-none" /><button className="rounded-lg bg-white/10 px-3 text-xs font-bold text-white">Search</button></form><div className="grid max-h-52 grid-cols-3 gap-2 overflow-y-auto">{commentGifsBusy ? <p className="col-span-3 py-6 text-center text-xs text-gray-400">Loading GIFs…</p> : commentGifs.map(url => <button key={url} type="button" onClick={() => { setCommentMedia({ mediaUrl: url, mediaType: 'gif' }); setShowCommentGifs(false); }} className="overflow-hidden rounded-lg"><img src={url} alt="Choose GIF" loading="lazy" className="h-20 w-full object-cover" /></button>)}</div></div>}
                        </form>

                        <div className="space-y-4 px-3 py-4 sm:px-4">
                            {commentsLoading && !comments.length && <div className="space-y-3" aria-label="Loading comments"><div className="h-16 animate-pulse rounded-2xl bg-white/[0.04]" /><div className="h-16 animate-pulse rounded-2xl bg-white/[0.04]" /></div>}
                            {!commentsLoading && !comments.length && <div className="py-5 text-center"><p className="text-sm font-semibold text-gray-300">No comments yet</p><p className="mt-1 text-xs text-gray-500">Start the conversation.</p></div>}
                            {sortedComments.map(item => (
                                <NestedComment key={item.id} comment={item} onReply={handleReplyToComment} onEdit={handleEditComment}
                                    onDelete={handleDeleteComment} onVote={handleCommentVote} currentUser={currentUser} onProfileClick={onOpenProfile} />
                            ))}
                        </div>
                    </section>
                )}
            </div>
            {zoomedMedia && <FullscreenMediaModal src={zoomedMedia.src} type={zoomedMedia.type} onClose={() => setZoomedMedia(null)} />}
            {showShare && <SocialShareSheet post={post} token={token} onClose={() => setShowShare(false)} onShareToChat={onShareToChat} onShared={onShare} />}
            {editOpen && <PostEditDialog post={post} busy={editBusy} onClose={() => setEditOpen(false)} onSave={savePostEdit} />}
        </article>
    );
};

const WhoToFollow = ({ token, onOpenProfile, onFollow }) => {
    const [suggestions, setSuggestions] = useState([]);
    const [busyIds, setBusyIds] = useState({});
    const [connectedIds, setConnectedIds] = useState({});

    useEffect(() => {
        if (!token) return;
        axios.get('/api/users/suggestions?limit=6', { headers: authHeaders(token) })
            .then(res => setSuggestions(res.data))
            .catch(() => {});
    }, [token]);

    if (!suggestions.length) return null;

    return (
        <div style={{ borderRadius: 16, overflow: 'hidden', background: '#16181c' }}>
            <h2 style={{ padding: '12px 16px', fontWeight: 800, fontSize: 18, display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>🎓 Campus & Friends</span>
            </h2>
            <div style={{ maxHeight: 360, overflowY: 'auto', overscrollBehavior: 'contain' }}>{suggestions.map(u => (
                <div key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderTop: '1px solid #27333b' }}
                    onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                    <button onClick={() => onOpenProfile(u.id)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', flexShrink: 0 }}>
                        <img src={u.avatar} alt="" style={{ width: 38, height: 38, borderRadius: '50%', objectFit: 'cover' }} />
                    </button>
                    <button onClick={() => onOpenProfile(u.id)} style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left' }}>
                        <p style={{ fontWeight: 700, fontSize: 13, color: '#e7e9ea', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{u.username}</p>
                        <p style={{ fontSize: 12, color: '#71767b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>@{u.platformId || (u.username || '').toLowerCase().replace(/\s+/g, '_')}</p>
                        {u.college ? (
                            <p style={{ fontSize: 11, color: '#25d366', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                🏫 {u.college}
                            </p>
                        ) : (u.location ? (
                            <p style={{ fontSize: 11, color: '#a78bfa', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                📍 {u.location}
                            </p>
                        ) : (
                            <p style={{ fontSize: 11, color: '#536471' }}>{u.suggestionReason}</p>
                        ))}
                    </button>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
                        <button disabled={busyIds[u.id]} onClick={async () => {
                            setBusyIds(x => ({ ...x, [u.id]: true }));
                            const result = await onFollow(u.id);
                            if (result?.isFollowing) setSuggestions(list => list.filter(x => x.id !== u.id));
                            setBusyIds(x => ({ ...x, [u.id]: false }));
                        }}
                            style={{ padding: '4px 12px', borderRadius: 9999, fontWeight: 700, fontSize: 12, background: '#e7e9ea', color: '#0f1419', border: 'none', cursor: 'pointer' }}>
                            {busyIds[u.id] ? '…' : 'Follow'}
                        </button>
                        <button disabled={busyIds[u.id] || connectedIds[u.id]} onClick={async () => {
                            setBusyIds(x => ({ ...x, [u.id]: true }));
                            try {
                                await axios.post(`/api/users/${u.id}/connect`, {}, { headers: authHeaders(token) });
                                setConnectedIds(x => ({ ...x, [u.id]: true }));
                            } catch (e) {
                                console.error('Connect failed', e);
                            }
                            setBusyIds(x => ({ ...x, [u.id]: false }));
                        }}
                            style={{ padding: '4px 12px', borderRadius: 9999, fontWeight: 700, fontSize: 11, background: connectedIds[u.id] ? 'rgba(37,211,102,0.15)' : '#25d366', color: connectedIds[u.id] ? '#25d366' : '#000', border: 'none', cursor: 'pointer' }}>
                            {connectedIds[u.id] ? '✓ Connected' : 'Connect'}
                        </button>
                    </div>
                </div>
            ))}</div>
        </div>
    );
};

const ChannelsList = ({ channels, loading, onOpen, onSubscribe, onCreateNew }) => (
    <div style={{ maxWidth: 600, margin: '0 auto', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid #27333b' }}>
            <h2 style={{ fontWeight: 800, fontSize: 20 }}>Spaces</h2>
            <button onClick={onCreateNew}
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 16px', borderRadius: 9999, fontWeight: 700, fontSize: 14, background: '#ff6a3d', color: '#fff', border: 'none', cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.background = '#ea5129'}
                onMouseLeave={e => e.currentTarget.style.background = '#ff6a3d'}>
                <PlusIcon style={{ width: 16, height: 16 }} />New Space
            </button>
        </div>
        {loading ? <CheetChatLoading /> : channels.length ? channels.map(ch => (
            <div key={ch.id} style={{ borderBottom: '1px solid #27333b' }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.03)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                <button onClick={() => onOpen(ch.id)} style={{ width: '100%', display: 'flex', gap: 16, padding: '16px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left' }}>
                    <div style={{ width: 56, height: 56, borderRadius: 16, overflow: 'hidden', flexShrink: 0, background: '#202327', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {ch.coverUrl ? <img src={ch.coverUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <SparklesIcon style={{ width: 28, height: 28, color: '#ff6a3d' }} />}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ fontWeight: 700, color: '#e7e9ea', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ch.name}</p>
                        <p style={{ fontSize: 14, color: '#71767b', marginTop: 2, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{ch.description || 'A community space'}</p>
                        <p style={{ fontSize: 12, color: '#71767b', marginTop: 6 }}>{ch.subscriberCount} members</p>
                    </div>
                </button>
                <div style={{ padding: '0 16px 16px' }}>
                    {ch.role === 'owner' ? <span style={{ fontSize: 12, fontWeight: 700, padding: '2px 10px', borderRadius: 9999, background: '#ff6a3d', color: '#fff' }}>Owner</span>
                        : ch.role === 'approved' ? <span style={{ fontSize: 12, fontWeight: 700, color: '#00ba7c', display: 'flex', alignItems: 'center', gap: 4 }}><CheckIcon style={{ width: 14, height: 14 }} />Member</span>
                        : ch.role === 'pending' ? <span style={{ fontSize: 12, fontWeight: 700, color: '#ffd400' }}>Request pending…</span>
                        : <button onClick={() => onSubscribe(ch.id)} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 16px', borderRadius: 9999, fontWeight: 700, fontSize: 14, background: 'transparent', border: '1px solid #ff6a3d', color: '#ff6a3d', cursor: 'pointer' }}>
                            <UserPlusIcon style={{ width: 16, height: 16 }} />Join
                        </button>}
                </div>
            </div>
        )) : <CheetChatEmptyState text="No spaces yet. Create one!" />}
    </div>
);

const ChannelView = ({ channel, posts, user, token, preview, media, caption, posting, fileRef, setCaption, setMedia, submitPost, likePost, retweetPost, sharePost, onShareToChat, deletePost, onPostEdited, toggleFollow, requestSubscribe, reviewRequest, openProfile, currentUser, onUpgrade }) => (
    <div style={{ maxWidth: 600, margin: '0 auto', width: '100%' }}>
        <div style={{ borderBottom: '1px solid #27333b' }}>
            <div style={{ height: 112, background: 'linear-gradient(135deg, #ff6a3d 0%, #764ba2 100%)', position: 'relative' }}>
                {channel.coverUrl && <img src={channel.coverUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
            </div>
            <div style={{ padding: '16px' }}>
                <h2 style={{ fontSize: 24, fontWeight: 800 }}>{channel.name}</h2>
                <p style={{ fontSize: 14, color: '#71767b', marginTop: 4 }}>{channel.description}</p>
                <p style={{ fontSize: 12, color: '#71767b', marginTop: 4 }}>
                    Created by{' '}
                    <button onClick={() => openProfile(channel.owner.id)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#ff6a3d', fontSize: 12 }}>@{(channel.owner.username || '').toLowerCase()}</button>
                    {' · '}{channel.subscriberCount} members
                </p>
                {(channel.role === 'none' || channel.role === 'rejected') && (
                    <button onClick={requestSubscribe} style={{ marginTop: 12, padding: '8px 20px', borderRadius: 9999, fontWeight: 700, fontSize: 14, background: '#ff6a3d', color: '#fff', border: 'none', cursor: 'pointer' }}>Request to join</button>
                )}
                {channel.role === 'pending' && <p style={{ marginTop: 12, color: '#ffd400', fontWeight: 700, fontSize: 14 }}>Request pending approval…</p>}
            </div>
        </div>
        {channel.role === 'owner' && channel.pendingRequests && channel.pendingRequests.length > 0 && (
            <div style={{ padding: '16px', borderBottom: '1px solid #27333b' }}>
                <h3 style={{ fontWeight: 700, marginBottom: 12 }}>Join Requests ({channel.pendingRequests.length})</h3>
                {channel.pendingRequests.map(req => (
                    <div key={req.id} style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
                        <img src={req.user.avatar} alt="" style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover' }} />
                        <span style={{ flex: 1, fontWeight: 500 }}>{req.user.username}</span>
                        <button onClick={() => reviewRequest(req.id, 'approve')} style={{ padding: 8, borderRadius: '50%', background: 'rgba(0,186,124,0.15)', border: 'none', cursor: 'pointer', color: '#00ba7c' }}><CheckIcon style={{ width: 20, height: 20 }} /></button>
                        <button onClick={() => reviewRequest(req.id, 'reject')} style={{ padding: 8, borderRadius: '50%', background: 'rgba(244,33,46,0.15)', border: 'none', cursor: 'pointer', color: '#f4212e' }}><XMarkIcon style={{ width: 20, height: 20 }} /></button>
                    </div>
                ))}
            </div>
        )}
        {channel.canPost && (
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #27333b' }}>
                <CheetChatComposer avatar={user && user.avatar} caption={caption} setCaption={setCaption} media={media} setMedia={setMedia} preview={preview} fileRef={fileRef} posting={posting} onSubmit={submitPost} premiumTier={getPremiumTier(user)} onUpgrade={onUpgrade} earnByDefault={user?.uiPreferences?.socialMonetizePosts} />
            </div>
        )}
        {posts.length ? posts.map(post => (
            <TweetCard key={post.id} post={post} currentUser={currentUser || user} token={token}
                onLike={() => likePost(post.id)} onRetweet={() => retweetPost(post.id)}
                onShare={count => sharePost(post.id, count)} onShareToChat={onShareToChat} onDelete={() => deletePost(post.id)} onEdited={onPostEdited}
                onFollow={() => toggleFollow(post.user.id)} onOpenProfile={openProfile} />
        )) : <CheetChatEmptyState text={channel.canPost ? 'No posts yet.' : 'Join this space to see content.'} />}
    </div>
);

const UserProfileView = ({ userId, currentUser, token, updateUser, onBack, onOpenProfile, onShareToChat, onDirectMessage }) => {
    const [profileData, setProfileData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [editMode, setEditMode] = useState(false);
    const [editForm, setEditForm] = useState({ username: '', bio: '', websiteUrl: '' });
    const [saving, setSaving] = useState(false);
    const [uploadingAvatar, setUploadingAvatar] = useState(false);
    const [uploadingCover, setUploadingCover] = useState(false);
    const [zoomedAvatar, setZoomedAvatar] = useState(false);
    const [profileTab, setProfileTab] = useState('posts');
    const [relationshipList, setRelationshipList] = useState(null);
    const [relationshipLoading, setRelationshipLoading] = useState(false);
    const [followRequests, setFollowRequests] = useState([]);
    const [privacySaving, setPrivacySaving] = useState(false);
    const [avatarHover, setAvatarHover] = useState(false);
    const avatarInputRef = useRef(null);
    const coverInputRef = useRef(null);
    const isOwnProfile = userId === (currentUser && currentUser.id);
    useBackHandler(editMode, () => setEditMode(false), 'social-edit-profile');

    const fetchProfile = useCallback(async () => {
        setLoading(true);
        try {
            const res = await axios.get('/api/social/users/' + userId, { headers: authHeaders(token) });
            setProfileData(res.data);
            setEditForm({ username: res.data.user.username || '', bio: res.data.user.bio || '', websiteUrl: res.data.user.websiteUrl || '' });
        } catch { } finally { setLoading(false); }
    }, [userId, token]);

    useEffect(() => { fetchProfile(); }, [fetchProfile]);

    useEffect(() => {
        if (!isOwnProfile) return;
        axios.get('/api/user/follow-requests', { headers: authHeaders(token) })
            .then(res => setFollowRequests(Array.isArray(res.data) ? res.data : []))
            .catch(() => setFollowRequests([]));
    }, [isOwnProfile, token]);

    const saveProfile = async () => {
        setSaving(true);
        try {
            const res = await axios.post('/api/users/profile', editForm, { headers: authHeaders(token) });
            setProfileData(prev => ({ ...prev, user: { ...prev.user, ...res.data } }));
            if (updateUser) updateUser(res.data);
            setEditMode(false);
        } catch { alert('Could not save profile'); } finally { setSaving(false); }
    };

    const uploadAvatar = async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        setUploadingAvatar(true);
        const fd = new FormData(); fd.append('avatar', file);
        try {
            const res = await axios.post('/api/user/avatar', fd, { headers: { ...authHeaders(token), 'Content-Type': 'multipart/form-data' } });
            setProfileData(prev => ({ ...prev, user: { ...prev.user, avatar: res.data.user.avatar } }));
            if (updateUser) updateUser(res.data.user);
        } catch { alert('Avatar upload failed'); } finally { setUploadingAvatar(false); }
    };
    const uploadCover = async (e) => {
        const file = e.target.files?.[0]; if (!file) return;
        setUploadingCover(true);
        const fd = new FormData(); fd.append('cover', file);
        try {
            const { data } = await axios.post('/api/user/cover', fd, { headers: { ...authHeaders(token), 'Content-Type': 'multipart/form-data' } });
            setProfileData(prev => ({ ...prev, user: { ...prev.user, coverUrl: data.user.coverUrl } }));
            updateUser?.(data.user);
        } catch (error) { alert(error.response?.data?.error || 'Cover photo upload failed'); }
        finally { setUploadingCover(false); }
    };

    const handleFollowToggle = async () => {
        if (!profileData) return;
        try {
            const res = await axios.post('/api/users/' + userId + '/follow', {}, { headers: authHeaders(token) });
            setProfileData(prev => ({ ...prev, user: { ...prev.user, isFollowing: res.data.isFollowing, followRequested: !!res.data.followRequested, followersCount: Math.max(0, prev.user.followersCount + (res.data.isFollowing ? 1 : prev.user.isFollowing ? -1 : 0)) } }));
        } catch { }
    };

    const toggleProfilePrivacy = async () => {
        if (!u || privacySaving) return;
        setPrivacySaving(true);
        try {
            const { data } = await axios.put('/api/user/privacy', { isProfilePrivate: !u.isProfilePrivate }, { headers: authHeaders(token) });
            setProfileData(prev => ({ ...prev, user: { ...prev.user, isProfilePrivate: data.isProfilePrivate } }));
            updateUser?.(data);
        } catch (error) { alert(error.response?.data?.error || 'Could not update account privacy'); }
        finally { setPrivacySaving(false); }
    };

    const openRelationships = async kind => {
        setRelationshipList({ kind, users: [] });
        setRelationshipLoading(true);
        try {
            const { data } = await axios.get(`/api/social/users/${userId}/${kind}`, { headers: authHeaders(token) });
            setRelationshipList({ kind, users: data });
        } catch (error) {
            setRelationshipList({ kind, users: [], error: error.response?.data?.error || 'Could not load accounts' });
        } finally { setRelationshipLoading(false); }
    };

    const reviewFollowRequest = async (requestId, action) => {
        try {
            await axios.post(`/api/user/follow-requests/${requestId}`, { action }, { headers: authHeaders(token) });
            setFollowRequests(prev => prev.filter(item => item.id !== requestId));
            if (action === 'approve') setProfileData(prev => ({ ...prev, user: { ...prev.user, followersCount: prev.user.followersCount + 1 } }));
        } catch (error) { alert(error.response?.data?.error || 'Could not update follow request'); }
    };

    const handleLike = async (postId) => {
        try { const res = await axios.post('/api/social/posts/' + postId + '/like', {}, { headers: authHeaders(token) }); setProfileData(prev => ({ ...prev, posts: prev.posts.map(p => p.id === postId ? { ...p, isLiked: res.data.isLiked, likesCount: res.data.likesCount } : p) })); } catch { }
    };
    const handleRetweet = async (postId) => {
        try { const res = await axios.post('/api/social/posts/' + postId + '/retweet', {}, { headers: authHeaders(token) }); setProfileData(prev => ({ ...prev, posts: prev.posts.map(p => p.id === postId ? { ...p, isRetweeted: res.data.isRetweeted, retweetCount: res.data.retweetCount } : p) })); } catch { }
    };
    const handleShare = (postId, shareCount) => setProfileData(prev => ({
        ...prev, posts: prev.posts.map(post => post.id === postId ? { ...post, shareCount } : post),
    }));
    const handleDelete = async (postId) => {
        if (!window.confirm('Delete this post?')) return;
        try { await axios.delete('/api/social/posts/' + postId, { headers: authHeaders(token) }); setProfileData(prev => ({ ...prev, posts: prev.posts.filter(p => p.id !== postId) })); } catch { alert('Delete failed'); }
    };

    if (loading) return <div style={{ height: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#000', color: '#e7e9ea' }}><CheetChatLoading /></div>;

    const u = profileData && profileData.user;
    const safeProfileWebsite = getSafeWebsiteUrl(u?.websiteUrl);
    const filteredProfilePosts = (profileData?.posts || []).filter(post => {
        const displayPost = post.isRetweet && post.originalPost ? post.originalPost : post;
        if (profileTab === 'media') {
            return !!displayPost.mediaUrl;
        }
        if (profileTab === 'likes') {
            return !!post.isLiked;
        }
        return true;
    });

    return (
        <div className="h-[100dvh] w-full flex flex-col bg-black text-[#e7e9ea] font-sans overflow-hidden">
            <header className="flex items-center gap-4 px-4 py-2 flex-shrink-0" style={{ background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(12px)', borderBottom: '1px solid #27333b' }}>
                <button onClick={onBack} className="p-2 rounded-full hover:bg-white/10 transition border-none bg-transparent cursor-pointer text-[#e7e9ea]">
                    <ArrowLeftIcon className="w-5 h-5" />
                </button>
                <div>
                    <h1 className="font-extrabold text-xl leading-tight">{u?.username}</h1>
                    <p className="text-sm" style={{ color: '#71767b' }}>{filteredProfilePosts.length} posts</p>
                </div>
            </header>
            <div className="flex-1 overflow-y-auto scrollbar-hide">
                <div className="h-32 sm:h-44 relative flex-shrink-0 overflow-hidden" style={{ background: 'linear-gradient(135deg, #ff6a3d 0%, #0747a6 50%, #764ba2 100%)' }}>
                    {u?.coverUrl && <img src={u.coverUrl} alt="Profile background" className="absolute inset-0 h-full w-full object-cover" />}
                    <div className="absolute inset-0 opacity-20" style={{ background: 'repeating-linear-gradient(45deg, transparent, transparent 10px, rgba(255,255,255,0.05) 10px, rgba(255,255,255,0.05) 20px)' }} />
                    {isOwnProfile && <><button onClick={() => coverInputRef.current?.click()} className="absolute bottom-3 right-3 rounded-full bg-black/65 px-3 py-2 text-xs font-bold text-white">{uploadingCover ? 'Uploading…' : 'Change background'}</button><input ref={coverInputRef} type="file" accept="image/*" hidden onChange={uploadCover} /></>}
                </div>

                <div className="px-4 pb-4">
                    <div className="flex items-start justify-between -mt-12 sm:-mt-16 mb-3">
                        <div className="relative" onMouseEnter={() => setAvatarHover(true)} onMouseLeave={() => setAvatarHover(false)}>
                            <button onClick={() => setZoomedAvatar(true)} className="block w-20 h-20 sm:w-28 sm:h-28 rounded-full overflow-hidden border-4 bg-black" style={{ borderColor: '#000' }} aria-label="View profile photo">
                                <img src={u?.avatar} alt={u?.username} className="w-full h-full object-cover" />
                            </button>
                            {isOwnProfile && (
                                <>
                                    <button onClick={() => avatarInputRef.current && avatarInputRef.current.click()} disabled={uploadingAvatar}
                                        style={{ position: 'absolute', inset: 0, borderRadius: '50%', border: 'none', cursor: 'pointer', background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: avatarHover ? 1 : 0, transition: 'opacity 0.15s' }}>
                                        {uploadingAvatar ? <div style={{ width: 24, height: 24, border: '2px solid rgba(255,255,255,0.3)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} /> : <ArrowUpTrayIcon style={{ width: 28, height: 28, color: '#fff' }} />}
                                    </button>
                                    <input ref={avatarInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={uploadAvatar} />
                                </>
                            )}
                        </div>
                        {isOwnProfile ? (
                            editMode ? (
                                <div style={{ display: 'flex', gap: 8, marginTop: 56 }}>
                                    <button onClick={() => setEditMode(false)} style={{ padding: '6px 16px', borderRadius: 9999, fontWeight: 700, fontSize: 14, border: '1px solid #27333b', background: 'transparent', color: '#e7e9ea', cursor: 'pointer' }}>Cancel</button>
                                    <button onClick={saveProfile} disabled={saving} style={{ padding: '6px 16px', borderRadius: 9999, fontWeight: 700, fontSize: 14, background: '#e7e9ea', color: '#0f1419', border: 'none', cursor: 'pointer' }}>{saving ? 'Saving…' : 'Save'}</button>
                                </div>
                            ) : (
                                <div className="mt-14 flex flex-wrap justify-end gap-2"><button disabled={privacySaving} onClick={toggleProfilePrivacy} style={{ padding: '6px 12px', borderRadius: 9999, fontWeight: 700, fontSize: 12, border: '1px solid #536471', background: 'transparent', color: '#e7e9ea', cursor: 'pointer' }}>{privacySaving ? 'Saving…' : u?.isProfilePrivate ? '🔒 Private' : '🌐 Public'}</button><button onClick={() => setEditMode(true)} style={{ padding: '6px 16px', borderRadius: 9999, fontWeight: 700, fontSize: 14, border: '1px solid #536471', background: 'transparent', color: '#e7e9ea', cursor: 'pointer' }}>Edit profile</button></div>
                            )
                        ) : (
                            <div style={{ marginTop: 56, display: 'flex', gap: 8 }}><button onClick={() => onDirectMessage?.(u)} className="rounded-full border border-[#536471] px-4 py-1.5 text-sm font-bold text-white">Message</button><button onClick={handleFollowToggle} style={{ padding: '6px 16px', borderRadius: 9999, fontWeight: 700, fontSize: 14, background: u && (u.isFollowing || u.followRequested) ? 'transparent' : '#e7e9ea', color: u && (u.isFollowing || u.followRequested) ? '#e7e9ea' : '#0f1419', border: u && (u.isFollowing || u.followRequested) ? '1px solid #536471' : 'none', cursor: 'pointer' }}>
                                {u && u.isFollowing ? 'Following' : u?.followRequested ? 'Requested' : u?.isProfilePrivate ? 'Request to follow' : 'Follow'}
                            </button></div>
                        )}
                    </div>

                    {editMode ? (
                        <div style={{ marginBottom: 12 }}>
                            <input value={editForm.username} onChange={e => setEditForm(p => ({ ...p, username: e.target.value }))} placeholder="Display name"
                                style={{ width: '100%', borderRadius: 8, padding: '12px 16px', fontSize: 20, fontWeight: 700, outline: 'none', background: '#202327', border: '1px solid #333639', color: '#e7e9ea', marginBottom: 8, boxSizing: 'border-box' }} />
                            <textarea value={editForm.bio} onChange={e => setEditForm(p => ({ ...p, bio: e.target.value }))} placeholder="Bio" rows={3} maxLength={160}
                                style={{ width: '100%', borderRadius: 8, padding: '12px 16px', fontSize: 14, outline: 'none', background: '#202327', border: '1px solid #333639', color: '#e7e9ea', resize: 'none', marginBottom: 8, boxSizing: 'border-box' }} />
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <LinkIcon style={{ width: 16, height: 16, color: '#71767b', flexShrink: 0 }} />
                                <input value={editForm.websiteUrl} onChange={e => setEditForm(p => ({ ...p, websiteUrl: e.target.value }))} placeholder="Website"
                                    style={{ flex: 1, borderRadius: 8, padding: '8px 16px', fontSize: 14, outline: 'none', background: '#202327', border: '1px solid #333639', color: '#e7e9ea' }} />
                            </div>
                        </div>
                    ) : (
                        <>
                            <h2 style={{ fontSize: 20, fontWeight: 800, lineHeight: 1.2 }}>{u && u.username}</h2>
                            <p style={{ fontSize: 14, color: '#71767b', marginBottom: 8 }}>Unique ID: @{u?.platformId || `user_${u?.id}`}</p>
                            {u && u.bio && <p style={{ fontSize: 15, lineHeight: 1.6, marginBottom: 8 }}>{u.bio}</p>}
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px', marginBottom: 12 }}>
                                {safeProfileWebsite && (
                                    <a href={safeProfileWebsite} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 14, color: '#ff6a3d', textDecoration: 'none' }}>
                                        <LinkIcon style={{ width: 16, height: 16 }} />{u.websiteUrl.replace(/^https?:\/\//, '')}
                                    </a>
                                )}
                                {u && u.joinedAt && (
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 14, color: '#71767b' }}>
                                        <CalendarIcon style={{ width: 16, height: 16 }} />Joined {new Date(u.joinedAt).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
                                    </span>
                                )}
                            </div>
                        </>
                    )}

                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16, marginBottom: 16 }}>
                        <button onClick={() => openRelationships('following')} style={{ fontSize: 14, border: 0, padding: 0, background: 'transparent', color: '#71767b', cursor: 'pointer' }}><strong style={{ fontWeight: 700, color: '#e7e9ea' }}>{u && u.followingCount || 0}</strong> Following</button>
                        <button onClick={() => openRelationships('followers')} style={{ fontSize: 14, border: 0, padding: 0, background: 'transparent', color: '#71767b', cursor: 'pointer' }}><strong style={{ fontWeight: 700, color: '#e7e9ea' }}>{u && u.followersCount || 0}</strong> Followers</button>
                    </div>

                    {isOwnProfile && followRequests.length > 0 && <section className="mb-4 rounded-2xl border border-[#27333b] bg-[#101318] p-4">
                        <h3 className="mb-3 text-sm font-bold text-white">Follow requests <span className="text-[#ff6a3d]">{followRequests.length}</span></h3>
                        {followRequests.map(item => <div key={item.id} className="flex items-center gap-3 py-2">
                            <img src={item.user.avatar} alt="" className="h-9 w-9 rounded-full object-cover" />
                            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{item.user.username}</span>
                            <button onClick={() => reviewFollowRequest(item.id, 'approve')} className="rounded-full bg-[#ff6a3d] px-3 py-1.5 text-xs font-bold text-white">Accept</button>
                            <button onClick={() => reviewFollowRequest(item.id, 'reject')} className="rounded-full border border-[#536471] px-3 py-1.5 text-xs font-bold text-white">Decline</button>
                        </div>)}
                    </section>}

                    <div style={{ display: 'flex', margin: '0 -16px', borderBottom: '1px solid #27333b' }}>
                        {['posts', 'replies', 'media', 'likes'].map(tab => (
                            <button key={tab} onClick={() => setProfileTab(tab)}
                                style={{ flex: 1, padding: '12px 0', fontSize: 14, fontWeight: 600, textTransform: 'capitalize', background: 'transparent', border: 'none', cursor: 'pointer', color: profileTab === tab ? '#e7e9ea' : '#71767b', position: 'relative' }}>
                                {tab}
                                {profileTab === tab && <div style={{ position: 'absolute', bottom: 0, left: '50%', transform: 'translateX(-50%)', height: 4, width: 40, borderRadius: 9999, background: '#ff6a3d' }} />}
                            </button>
                        ))}
                    </div>
                </div>

                {profileData?.privateProfileLocked ? <div className="flex flex-col items-center gap-2 px-6 py-16 text-center"><span className="text-3xl">🔒</span><strong className="text-lg">This account is private</strong><p className="text-sm text-[#71767b]">Request to follow to see their posts and connections.</p></div> : filteredProfilePosts.length ? filteredProfilePosts.map(post => (
                    <TweetCard key={post.id} post={post} currentUser={currentUser} token={token}
                        onLike={() => handleLike(post.id)} onRetweet={() => handleRetweet(post.id)}
                        onShare={count => handleShare(post.id, count)} onShareToChat={onShareToChat} onDelete={() => handleDelete(post.id)}
                        onEdited={updated => setProfileData(previous => ({ ...previous, posts: previous.posts.map(item => item.id === updated.id ? updated : item) }))}
                        onFollow={() => {}} onOpenProfile={onOpenProfile} />
                )) : <CheetChatEmptyState text={isOwnProfile ? "You haven't posted yet." : "No posts yet."} />}
            </div>
            {relationshipList && <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4" onClick={() => setRelationshipList(null)}><section className="flex max-h-[78dvh] w-full max-w-md flex-col rounded-t-3xl border border-[#27333b] bg-[#101318] p-4 sm:rounded-3xl" onClick={event => event.stopPropagation()}><header className="mb-3 flex items-center justify-between"><h3 className="text-lg font-bold text-white">{relationshipList.kind === 'followers' ? 'Followers' : 'Following'}</h3><button onClick={() => setRelationshipList(null)} className="rounded-full px-3 py-1 text-sm text-white hover:bg-white/10">Close</button></header><div className="overflow-y-auto">{relationshipLoading ? <p className="py-8 text-center text-sm text-gray-400">Loading…</p> : relationshipList.error ? <p className="py-8 text-center text-sm text-gray-400">{relationshipList.error}</p> : relationshipList.users.length ? relationshipList.users.map(account => <button key={account.id} onClick={() => { setRelationshipList(null); onOpenProfile?.(account.id); }} className="flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-white/5"><img src={account.avatar} alt="" className="h-11 w-11 rounded-full object-cover"/><span className="font-semibold text-white">{account.username}</span></button>) : <p className="py-8 text-center text-sm text-gray-400">No accounts to show yet.</p>}</div></section></div>}
            {zoomedAvatar && <FullscreenMediaModal src={u?.avatar} type="image" onClose={() => setZoomedAvatar(false)} />}
        </div>
    );
};

const Social = ({ onBack, deepLink, onDeepLinkConsumed, onShareToChat, onDirectMessage, openComposerRequest = 0 }) => {
    const navigate = useNavigate();
    const pathname = usePathname();
    const { user, token, updateUser } = useContext(AuthContext);
    const [activeTab, setActiveTab] = useState(() => {
        const saved = user?.uiPreferences?.socialDefaultFeed
            || localStorage.getItem(`social_default_feed_${user?.id || 'default'}`);
        return ['for-you', 'following', 'community'].includes(saved) ? saved : 'for-you';
    });
    const feedCacheRef = useRef(new Map());
    const feedRequestsRef = useRef(new Map());
    const nextFeedCursorRef = useRef(new Map());
    const moreFeedRequestsRef = useRef(new Set());
    const feedScrollRef = useRef(null);
    const activeTabRef = useRef(activeTab);
    const activeUserRef = useRef(user?.id);
    activeTabRef.current = activeTab;
    activeUserRef.current = user?.id;
    const [posts, setPosts] = useState(() => feedCacheRef.current.get(feedCacheKey(user?.id, activeTab))?.posts || []);
    const [channels, setChannels] = useState([]);
    const [selectedChannel, setSelectedChannel] = useState(null);
    const [channelPosts, setChannelPosts] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [caption, setCaption] = useState('');
    const [affiliateCode, setAffiliateCode] = useState('');
    const [media, setMedia] = useState([]);
    const [pollOptions, setPollOptions] = useState(['', '']);
    const [preview, setPreview] = useState([]);
    const [premiumPrompt, setPremiumPrompt] = useState(false);
    const [premiumPromptReason, setPremiumPromptReason] = useState('posts');
    const [premiumPlans, setPremiumPlans] = useState([]);
    const [selectedPremiumPlan, setSelectedPremiumPlan] = useState('medium_monthly');
    const [premiumCheckoutEnabled, setPremiumCheckoutEnabled] = useState(false);
    const [premiumBuying, setPremiumBuying] = useState(false);
    const [posting, setPosting] = useState(false);
    const [showChannelForm, setShowChannelForm] = useState(false);
    const [channelForm, setChannelForm] = useState({ name: '', description: '', cover: null });
    const [profileView, setProfileView] = useState(null);
    const [highlightedPostId, setHighlightedPostId] = useState(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [trends, setTrends] = useState([]);
    const [loadingTrends, setLoadingTrends] = useState(true);

    useBackHandler(Boolean(showChannelForm), () => setShowChannelForm(false), 'social-channel-form');
    useBackHandler(Boolean(selectedChannel), () => setSelectedChannel(null), 'social-channel');
    useBackHandler(Boolean(profileView), () => { setProfileView(null); navigate('/social', { replace: true }); }, 'social-profile');
    useEffect(() => {
        if (!pathname.startsWith('/profile/')) setProfileView(null);
    }, [pathname]);
    const fileRef = useRef(null);
    const coverRef = useRef(null);
    const highlightedRef = useRef(null);
    const deepLinkHandled = useRef('');

    const fetchPosts = useCallback(async (tab, { force = false } = {}) => {
        const t = tab || activeTab;
        const key = feedCacheKey(user?.id, t);
        const pending = feedRequestsRef.current.get(key);
        if (pending && !force) return pending;
        const task = (async () => {
            let cached = feedCacheRef.current.get(key);
            if (!cached && user?.id) {
                const stored = await loadSocialFeedCache(user.id, t);
                if (stored) {
                    cached = stored;
                    feedCacheRef.current.set(key, stored);
                    if (stored.paginationLoaded) nextFeedCursorRef.current.set(key, stored.nextCursor || null);
                }
            }
            if (activeTabRef.current === t && activeUserRef.current === user?.id) {
                if (cached?.posts) setPosts(cached.posts);
                else setPosts([]);
                setLoading(!cached?.posts?.length);
            }
            if (!force && cached?.posts && cached.paginationLoaded && isSocialFeedCacheFresh(cached.updatedAt)) {
                if (activeTabRef.current === t && activeUserRef.current === user?.id) setLoading(false);
                return cached.posts;
            }

            try {
                if (force) nextFeedCursorRef.current.delete(key);
                const feed = t === 'following' ? 'following' : t === 'community' ? 'community' : t === 'news' ? 'news' : 'all';
                const res = await axios.get('/api/social/posts?feed=' + feed, { headers: authHeaders(token) });
                const nextPosts = Array.isArray(res.data) ? res.data : [];
                const nextCursor = res.headers?.['x-next-cursor'] || null;
                nextFeedCursorRef.current.set(key, nextCursor);
                const nextCache = { posts: nextPosts, nextCursor, paginationLoaded: true, updatedAt: Date.now() };
                feedCacheRef.current.set(key, nextCache);
                saveSocialFeedCache(user?.id, t, nextPosts, nextCursor);
                if (activeTabRef.current === t && activeUserRef.current === user?.id) setPosts(nextPosts);
                return nextPosts;
            } catch {
                return cached?.posts || [];
            } finally {
                if (activeTabRef.current === t && activeUserRef.current === user?.id) setLoading(false);
            }
        })();
        feedRequestsRef.current.set(key, task);
        try { return await task; }
        finally { if (feedRequestsRef.current.get(key) === task) feedRequestsRef.current.delete(key); }
    }, [token, activeTab, user?.id]);

    const loadMorePosts = useCallback(async () => {
        const tab = activeTabRef.current;
        const userId = activeUserRef.current;
        if (!token || !userId || selectedChannel || tab === 'channels') return;
        const key = feedCacheKey(userId, tab);
        const cursor = nextFeedCursorRef.current.get(key);
        if (!cursor || moreFeedRequestsRef.current.has(key)) return;
        moreFeedRequestsRef.current.add(key);
        if (activeTabRef.current === tab && activeUserRef.current === userId) setLoadingMore(true);
        const feed = tab === 'following' ? 'following' : tab === 'community' ? 'community' : tab === 'news' ? 'news' : 'all';
        try {
            const res = await axios.get(`/api/social/posts?feed=${feed}&cursor=${encodeURIComponent(cursor)}`, { headers: authHeaders(token) });
            const page = Array.isArray(res.data) ? res.data : [];
            const nextCursor = res.headers?.['x-next-cursor'] || null;
            nextFeedCursorRef.current.set(key, nextCursor);
            const entry = feedCacheRef.current.get(key) || { posts: [], updatedAt: 0 };
            // The API restarts from the newest eligible post after reaching
            // the end, so repeated IDs are intentional and keep the feed
            // continuously populated as the reader scrolls.
            const nextPosts = [...(entry.posts || []), ...page];
            const nextCache = { posts: nextPosts, nextCursor, paginationLoaded: true, updatedAt: Date.now() };
            feedCacheRef.current.set(key, nextCache);
            saveSocialFeedCache(userId, tab, nextPosts, nextCursor);
            if (activeTabRef.current === tab && activeUserRef.current === userId) {
                setPosts(current => {
                    return [...current, ...page];
                });
            }
        } catch (error) {
            if (error.response?.status === 400) {
                nextFeedCursorRef.current.delete(key);
                await fetchPosts(tab, { force: true });
            }
        } finally {
            moreFeedRequestsRef.current.delete(key);
            if (activeTabRef.current === tab && activeUserRef.current === userId) setLoadingMore(false);
        }
    }, [token, selectedChannel, fetchPosts]);

    const updateCachedFeed = (feed, update) => {
        setPosts(current => {
            const next = update(current);
            const key = feedCacheKey(user?.id, feed);
            const nextCursor = nextFeedCursorRef.current.get(key) || null;
            const entry = { posts: next, nextCursor, paginationLoaded: true, updatedAt: Date.now() };
            feedCacheRef.current.set(key, entry);
            saveSocialFeedCache(user?.id, feed, next, nextCursor);
            return next;
        });
    };

    useEffect(() => {
        if (!token) return;
        let cancelled = false;
        setLoadingTrends(true);
        axios.get('/api/social/trends', { headers: authHeaders(token) })
            .then(({ data }) => { if (!cancelled) setTrends(Array.isArray(data) ? data : data.trends || []); })
            .catch(() => { if (!cancelled) setTrends([]); })
            .finally(() => { if (!cancelled) setLoadingTrends(false); });
        return () => { cancelled = true; };
    }, [token]);

    useEffect(() => {
        if (!openComposerRequest) return;
        setProfileView(null); setSelectedChannel(null); setActiveTab('news');
        window.setTimeout(() => document.querySelector('[data-ducor-composer] textarea')?.focus(), 120);
    }, [openComposerRequest]);

    useEffect(() => {
        const openDraft = event => {
            setProfileView(null); setSelectedChannel(null); setActiveTab('for-you');
            setCaption(event.detail?.text || '');
            setAffiliateCode(event.detail?.affiliateCode || '');
            window.setTimeout(() => document.querySelector('[data-ducor-composer] textarea')?.focus(), 160);
        };
        window.addEventListener('ducor-open-social-draft', openDraft);
        return () => window.removeEventListener('ducor-open-social-draft', openDraft);
    }, []);

    const fetchChannels = useCallback(async () => {
        setLoading(true);
        try { const res = await axios.get('/api/social/channels', { headers: authHeaders(token) }); setChannels(res.data); } catch { } finally { setLoading(false); }
    }, [token]);

    const fetchChannel = async (channelId) => {
        setLoading(true);
        try { const res = await axios.get('/api/social/channels/' + channelId, { headers: authHeaders(token) }); setSelectedChannel(res.data.channel); setChannelPosts(res.data.posts); } catch { } finally { setLoading(false); }
    };

    useEffect(() => {
        if (!token) return;
        if (activeTab === 'channels') fetchChannels(); else fetchPosts(activeTab, { force: true });
    }, [activeTab, token, fetchChannels, fetchPosts]);

    useEffect(() => {
        if (!token) return;
        const refreshOnReturn = () => {
            if (!document.hidden && activeTabRef.current !== 'channels') fetchPosts(activeTabRef.current, { force: true });
        };
        document.addEventListener('visibilitychange', refreshOnReturn);
        window.addEventListener('online', refreshOnReturn);
        return () => {
            document.removeEventListener('visibilitychange', refreshOnReturn);
            window.removeEventListener('online', refreshOnReturn);
        };
    }, [token, fetchPosts]);

    useEffect(() => {
        if (!deepLink) { deepLinkHandled.current = ''; return; }
        const deepLinkKey = `${deepLink.type}:${deepLink.id}`;
        if (deepLinkHandled.current === deepLinkKey) return;
        deepLinkHandled.current = deepLinkKey;
        if (deepLink.type !== 'profile') setProfileView(null);
        if (deepLink.type === 'profile') { setProfileView({ userId: deepLink.id }); onDeepLinkConsumed && onDeepLinkConsumed(); }
        else if (deepLink.type === 'channel') { setActiveTab('channels'); fetchChannel(deepLink.id); onDeepLinkConsumed && onDeepLinkConsumed(); }
        else if (deepLink.type === 'post') {
            activeTabRef.current = 'for-you';
            setActiveTab('for-you'); setSelectedChannel(null);
            fetchPosts('for-you').then(async loadedPosts => {
                const targetExists = loadedPosts.some(post => String(post.id) === String(deepLink.id));
                if (!targetExists) await fetchPosts('for-you', { force: true });
                setHighlightedPostId(deepLink.id);
                onDeepLinkConsumed && onDeepLinkConsumed();
                setTimeout(() => setHighlightedPostId(null), 4000);
            });
        }
    }, [deepLink]);

    useEffect(() => {
        if (!highlightedPostId || !highlightedRef.current) return;
        requestAnimationFrame(() => highlightedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    }, [highlightedPostId, posts, channelPosts, activeTab]);

    useEffect(() => {
        if (!media.length) { setPreview([]); return; }
        const urls = media.map(file => URL.createObjectURL(file));
        setPreview(urls);
        return () => urls.forEach(url => URL.revokeObjectURL(url));
    }, [media]);

    const submitPost = async (channelId, postKind = 'standard', premiumOptions = {}) => {
        if (typeof postKind === 'object') { premiumOptions = postKind; postKind = premiumOptions.postKind || 'standard'; }
        if (!caption.trim() && media.length === 0 && !premiumOptions.postTitle && !premiumOptions.articleTitle) return false;
        setPosting(true);
        const fd = new FormData();
        fd.append('caption', caption);
        fd.append('postKind', postKind);
        if (affiliateCode) fd.append('affiliateCode', affiliateCode);
        if (premiumOptions.postTitle) fd.append('postTitle', premiumOptions.postTitle);
        if (premiumOptions.linkUrl) fd.append('linkUrl', premiumOptions.linkUrl);
        if (premiumOptions.articleTitle) fd.append('articleTitle', premiumOptions.articleTitle);
        if (Array.isArray(premiumOptions.pollOptions) && premiumOptions.pollOptions.length >= 2) fd.append('pollOptions', JSON.stringify(premiumOptions.pollOptions));
        if (premiumOptions.isMonetized) fd.append('isMonetized', 'true');
        if (Number.isFinite(premiumOptions.mediaDuration)) fd.append('mediaDuration', String(premiumOptions.mediaDuration));
        if (postKind === 'community' && pollOptions.filter(item => item.trim()).length >= 2) fd.append('pollOptions', JSON.stringify(pollOptions.filter(item => item.trim())));
        if (channelId) fd.append('channelId', channelId);
        media.forEach(file => fd.append('media', file));
        try {
            const res = await axios.post('/api/social/posts', fd, { headers: { ...authHeaders(token), 'Content-Type': 'multipart/form-data' } });
            channelId ? setChannelPosts(p => [res.data, ...p]) : updateCachedFeed(activeTab, p => [res.data, ...p]);
            axios.get('/api/social/trends', { headers: authHeaders(token) }).then(({ data }) => setTrends(Array.isArray(data) ? data : data.trends || [])).catch(() => {});
            setCaption(''); setAffiliateCode(''); setMedia([]); setPollOptions(['', '']); if (fileRef.current) fileRef.current.value = '';
            return true;
        } catch (err) {
            if (err.response?.data?.code === 'DAILY_POST_LIMIT_REACHED') {
                axios.get('/api/payments/config', { headers: authHeaders(token) }).then(({ data }) => { setPremiumPlans(data.premiumPlans || []); setPremiumCheckoutEnabled(Boolean(data.enabled)); }).catch(() => {});
                setPremiumPromptReason('posts');
                setPremiumPrompt(true);
            } else if (err.response?.data?.code === 'PREMIUM_VIDEO_LENGTH_REQUIRED') {
                showPremiumUpgrade('video');
            } else alert(err.response?.data?.error || 'Could not post');
            return false;
        } finally { setPosting(false); }
    };

    const buyPremium = async (autopay = false) => {
        setPremiumBuying(true);
        try {
            const headers = authHeaders(token);
            const config = await axios.get('/api/payments/config', { headers });
            if (!config.data.enabled) throw new Error('Premium checkout is not configured yet.');
            const selectedPlan = (config.data.premiumPlans || []).find(plan => plan.code === selectedPremiumPlan);
            if (!selectedPlan) throw new Error('Choose a valid Premium plan.');
            if (autopay && !selectedPlan.autopayEnabled) throw new Error('Autopay is not configured for this plan yet.');
            const order = await axios.post(autopay ? '/api/premium/subscription' : '/api/premium/order', { clientRequestId: newPaymentRequestId(), planCode: selectedPremiumPlan }, { headers });
            await loadRazorpayCheckout();
            const { payment, subscription, checkout } = order.data;
            if (autopay && !['created', 'pending'].includes(subscription.status)) {
                throw new Error('Manage your existing AutoPay in Settings → Premium.');
            }
            const instance = new window.Razorpay({
                key: checkout.keyId, name: 'Ducor Premium',
                description: `${selectedPlan.name} · ${autopay ? 'recurring Autopay' : 'one-time access'}`,
                prefill: getRazorpayUpiPrefill(user),
                config: getRazorpayUpiCheckoutConfig({ autopay }),
                ...(autopay ? { subscription_id: subscription.providerSubscriptionId } : { amount: Math.round(payment.amount * 100), currency: payment.currency, order_id: payment.providerOrderId }),
                handler: async result => {
                    try {
                        if (autopay) {
                            const verified = await axios.post('/api/premium/subscription/verify', result, { headers });
                            if (!verified.data.premiumActive) {
                                alert('Autopay mandate authorized. Premium activates after Razorpay confirms the selected plan charge.');
                                setPremiumPrompt(false);
                                return;
                            }
                            updateUser?.({ ...user, isPremium: true, premiumTier: getPremiumTierForPlan(selectedPremiumPlan), premiumPlanCode: selectedPremiumPlan, premiumExpiresAt: verified.data.premiumExpiresAt });
                        } else {
                            const verified = await axios.post(`/api/payments/orders/${payment.id}/verify`, result, { headers });
                            if (verified.data.status !== 'approved') {
                                alert('Payment authorization received. Premium activates after Razorpay confirms capture.');
                                return;
                            }
                            updateUser?.({ ...user, isPremium: true, premiumTier: getPremiumTierForPlan(selectedPremiumPlan), premiumPlanCode: selectedPremiumPlan, premiumExpiresAt: verified.data.premiumExpiresAt });
                        }
                        setPremiumPrompt(false);
                            alert(autopay ? 'Autopay is active. Premium is enabled for your paid period.' : 'Payment verified. Premium is active for the selected period.');
                    } catch (error) {
                        alert(error.response?.data?.error || 'Payment verification is pending. Check your Premium status before retrying.');
                    } finally {
                        setPremiumBuying(false);
                    }
                },
                modal: { ondismiss: () => setPremiumBuying(false) }, theme: { color: '#8b5cf6' },
            });
            instance.on('payment.failed', response => { setPremiumBuying(false); alert(response.error?.description || 'Payment failed'); });
            instance.open();
        } catch (error) { setPremiumBuying(false); alert(error.response?.data?.error || error.message || 'Premium checkout could not be opened.'); }
    };

    const showPremiumUpgrade = (reason = 'posts') => {
        setPremiumPromptReason(reason);
        axios.get('/api/payments/config', { headers: authHeaders(token) }).then(({ data }) => { setPremiumPlans(data.premiumPlans || []); setPremiumCheckoutEnabled(Boolean(data.enabled)); }).catch(() => {});
        setPremiumPrompt(true);
    };

    const createChannel = async (e) => {
        e.preventDefault();
        const fd = new FormData(); fd.append('name', channelForm.name); fd.append('description', channelForm.description);
        if (channelForm.cover) fd.append('cover', channelForm.cover);
        try {
            const res = await axios.post('/api/social/channels', fd, { headers: { ...authHeaders(token), 'Content-Type': 'multipart/form-data' } });
            setChannels(p => [res.data, ...p]); setSelectedChannel(res.data); setChannelPosts([]);
            setChannelForm({ name: '', description: '', cover: null }); setShowChannelForm(false);
        } catch (err) { alert((err.response && err.response.data && err.response.data.error) || 'Could not create'); }
    };

    const toggleFollow = async (targetUserId) => {
        if (targetUserId === user.id) return;
        try {
            const res = await axios.post('/api/users/' + targetUserId + '/follow', {}, { headers: authHeaders(token) });
            const patch = p => p.user.id === targetUserId ? { ...p, user: { ...p.user, isFollowing: res.data.isFollowing } } : p;
            updateCachedFeed(activeTab, p => p.map(patch)); setChannelPosts(p => p.map(patch));
            return res.data;
        } catch { return null; }
    };
    const requestSubscribe = async (channelId) => {
        try { const res = await axios.post('/api/social/channels/' + channelId + '/subscribe', {}, { headers: authHeaders(token) }); setChannels(p => p.map(ch => ch.id === channelId ? { ...ch, role: res.data.role } : ch)); if (selectedChannel && selectedChannel.id === channelId) setSelectedChannel(p => ({ ...p, role: res.data.role })); } catch { }
    };
    const reviewRequest = async (membershipId, action) => {
        try { const res = await axios.post('/api/social/channels/' + selectedChannel.id + '/members/' + membershipId, { action }, { headers: authHeaders(token) }); setSelectedChannel(res.data); setChannels(p => p.map(ch => ch.id === res.data.id ? res.data : ch)); } catch { }
    };
    const likePost = async (postId, isChannelPost) => {
        try { const res = await axios.post('/api/social/posts/' + postId + '/like', {}, { headers: authHeaders(token) }); const patch = p => p.id === postId ? { ...p, isLiked: res.data.isLiked, likesCount: res.data.likesCount } : p; isChannelPost ? setChannelPosts(p => p.map(patch)) : updateCachedFeed(activeTab, p => p.map(patch)); } catch { }
    };
    const retweetPost = async (postId, isChannelPost) => {
        try { const res = await axios.post('/api/social/posts/' + postId + '/retweet', {}, { headers: authHeaders(token) }); const patch = p => p.id === postId ? { ...p, isRetweeted: res.data.isRetweeted, retweetCount: res.data.retweetCount } : p; isChannelPost ? setChannelPosts(p => p.map(patch)) : updateCachedFeed(activeTab, p => p.map(patch)); if (!isChannelPost) fetchPosts(activeTab, { force: true }); } catch { }
    };
    const sharePost = (postId, isChannelPost, shareCount) => {
        const patch = p => p.id === postId ? { ...p, shareCount } : p;
        isChannelPost ? setChannelPosts(p => p.map(patch)) : updateCachedFeed(activeTab, p => p.map(patch));
    };
    const votePoll = async (postId, optionIndex, isChannelPost = false) => {
        try {
            const { data } = await axios.post(`/api/social/posts/${postId}/poll-vote`, { optionIndex }, { headers: authHeaders(token) });
            const patch = post => post.id === postId ? { ...post, poll: data } : post;
            isChannelPost ? setChannelPosts(items => items.map(patch)) : updateCachedFeed(activeTab, items => items.map(patch));
        } catch (error) { alert(error.response?.data?.error || 'Could not record vote'); }
    };
    const deletePost = async (postId, isChannelPost) => {
        if (!window.confirm('Delete this post?')) return;
        try { await axios.delete('/api/social/posts/' + postId, { headers: authHeaders(token) }); isChannelPost ? setChannelPosts(p => p.filter(x => x.id !== postId)) : updateCachedFeed(activeTab, p => p.filter(x => x.id !== postId)); } catch { alert('Delete failed'); }
    };

    const openProfile = (userId) => { setProfileView({ userId }); navigate(`/profile/${encodeURIComponent(userId)}`); };

    if (profileView) return (
        <UserProfileView userId={profileView.userId} currentUser={user} token={token} updateUser={updateUser}
            onBack={() => { setProfileView(null); navigate('/social', { replace: true }); }} onOpenProfile={openProfile} onShareToChat={onShareToChat} onDirectMessage={onDirectMessage} />
    );
    const currentPosts = selectedChannel ? channelPosts : posts;
    const TABS = [{ key: 'for-you', label: 'For You' }, { key: 'news', label: 'News' }, { key: 'community', label: 'Community' }, { key: 'following', label: 'Following' }, { key: 'channels', label: 'Spaces' }];

    const displayedPosts = currentPosts.filter(post => {
        if (!searchQuery) return true;
        const q = searchQuery.toLowerCase();
        const captionMatch = post.caption?.toLowerCase().includes(q);
        const titleMatch = post.title?.toLowerCase().includes(q) || post.articleTitle?.toLowerCase().includes(q);
        const linkMatch = post.linkUrl?.toLowerCase().includes(q);
        const nameMatch = post.user?.username?.toLowerCase().includes(q);
        return captionMatch || titleMatch || linkMatch || nameMatch;
    });

    const displayedChannels = channels.filter(ch => {
        if (!searchQuery) return true;
        const q = searchQuery.toLowerCase();
        return ch.name?.toLowerCase().includes(q) || ch.description?.toLowerCase().includes(q);
    });

    return (
        <div className="reddit-social h-[100dvh] w-full flex flex-col bg-[#0b141b] text-[#d7dadc] font-sans antialiased overflow-hidden">
            <div className="flex flex-1 overflow-hidden w-full max-w-[1250px] mx-auto">
                {/* LEFT SIDEBAR */}
                <aside className="hidden md:flex flex-col w-[72px] xl:w-[275px] flex-shrink-0 p-2 xl:p-4 border-r border-[#27333b] h-full justify-between overflow-y-auto scrollbar-hide">
                    <div className="flex flex-col items-center xl:items-start w-full">
                        <div className="px-3 mb-4 mt-2">
                            <CheetChatLogo hideTextOnMobile={true} />
                        </div>
                        {[
                            { icon: <HomeIcon className="w-7 h-7" />, label: 'Home', action: () => { setSelectedChannel(null); setActiveTab('for-you'); } },
                            { icon: <NewspaperIcon className="w-7 h-7" />, label: 'News', action: () => { setSelectedChannel(null); setActiveTab('news'); } },
                            { icon: <ChartBarIcon className="w-7 h-7" />, label: 'Community', action: () => { setSelectedChannel(null); setActiveTab('community'); } },
                            { icon: <UsersIcon className="w-7 h-7" />, label: 'Spaces', action: () => { setSelectedChannel(null); setActiveTab('channels'); } },
                            { icon: <UserCircleIcon className="w-7 h-7" />, label: 'Profile', action: () => openProfile(user.id) },
                            { icon: <ArrowLeftIcon className="w-7 h-7" />, label: 'Back', action: onBack },
                        ].map(({ icon, label, action }) => (
                            <button key={label} onClick={action}
                                className="flex items-center justify-center xl:justify-start gap-4 p-3 rounded-full w-full bg-transparent border-none cursor-pointer text-[#e7e9ea] hover:bg-white/10 transition-colors mb-2"
                            >
                                {icon}
                                <span className="hidden xl:inline text-lg font-medium">{label}</span>
                            </button>
                        ))}
                        <button
                            onClick={() => { setSelectedChannel(null); setActiveTab('for-you'); }}
                            className="w-12 h-12 xl:w-full xl:h-auto xl:py-3.5 rounded-full font-bold text-base flex items-center justify-center bg-[#ff6a3d] text-white hover:bg-[#ea5129] transition-colors mt-4 border-none cursor-pointer shadow-lg"
                        >
                            <span className="hidden xl:inline">Post</span>
                            <span className="xl:hidden"><PlusIcon className="w-6 h-6" /></span>
                        </button>
                    </div>

                    <button onClick={() => openProfile(user.id)}
                        className="flex items-center justify-center xl:justify-start gap-3 p-2 rounded-full bg-transparent border-none cursor-pointer w-full hover:bg-white/10 transition-colors"
                    >
                        <img src={user && user.avatar} alt="" className="w-10 h-10 rounded-full object-cover flex-shrink-0" />
                        <div className="hidden xl:block min-w-0 flex-1 text-left">
                            <p className="font-bold text-sm text-[#e7e9ea] truncate">{user && user.username}</p>
                            <p className="text-xs text-[#71767b] truncate">@{user && (user.username || '').toLowerCase().replace(/\s+/g, '_')}</p>
                        </div>
                        <EllipsisHorizontalIcon className="hidden xl:block w-5 h-5 text-[#71767b] flex-shrink-0" />
                    </button>
                </aside>

                {/* MAIN COLUMN */}
                <main className="flex-1 min-w-0 flex flex-col overflow-hidden border-r border-[#27333b]">
                    {/* Tab bar / header */}
                    <div className="flex-shrink-0">
                        {!selectedChannel ? (
                            <div className="social-feed-tabs flex border-b border-[#27333b] bg-black/80 backdrop-blur-md sticky top-0 z-10">
                                {TABS.map(({ key, label }) => (
                                    <button key={key} onClick={() => setActiveTab(key)}
                                        className="min-w-0 flex-1 whitespace-nowrap py-4 text-xs font-bold bg-transparent border-none cursor-pointer transition-colors relative sm:text-sm"
                                        style={{ color: activeTab === key ? '#e7e9ea' : '#71767b' }}>
                                        {label}
                                        {activeTab === key && <div className="absolute bottom-0 left-1/2 -translate-x-1/2 h-[4px] w-14 rounded-full bg-[#ff6a3d]" />}
                                    </button>
                                ))}
                            </div>
                        ) : (
                            <div className="flex items-center gap-3 px-4 py-3 border-b border-[#27333b] bg-black/80 backdrop-blur-md sticky top-0 z-10">
                                <button onClick={() => setSelectedChannel(null)} className="p-2 rounded-full bg-transparent border-none cursor-pointer text-[#e7e9ea] hover:bg-white/10 transition-colors">
                                    <ArrowLeftIcon className="w-5 h-5" />
                                </button>
                                <div>
                                    <h1 className="font-extrabold text-xl leading-tight">{selectedChannel.name}</h1>
                                    <p className="text-xs text-[#71767b]">{selectedChannel.subscriberCount} members</p>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Scrollable feed */}
                    <div
                        ref={feedScrollRef}
                        onScroll={event => {
                            const element = event.currentTarget;
                            if (element.scrollHeight - element.scrollTop - element.clientHeight < 650) loadMorePosts();
                        }}
                        className="flex-1 overflow-y-auto scrollbar-hide"
                    >
                        {selectedChannel ? (
                            <ChannelView channel={selectedChannel} posts={currentPosts} user={user} token={token} preview={preview} media={media} caption={caption} posting={posting} fileRef={fileRef} setCaption={setCaption} setMedia={setMedia}
                                submitPost={options => submitPost(selectedChannel.id, options)} likePost={id => likePost(id, true)} retweetPost={id => retweetPost(id, true)} sharePost={(id, count) => sharePost(id, true, count)} onShareToChat={onShareToChat} deletePost={id => deletePost(id, true)}
                                onPostEdited={updated => setChannelPosts(items => items.map(item => item.id === updated.id ? updated : item))}
                                toggleFollow={toggleFollow} requestSubscribe={() => requestSubscribe(selectedChannel.id)} reviewRequest={reviewRequest} openProfile={openProfile} currentUser={user} onUpgrade={showPremiumUpgrade} />
                        ) : activeTab === 'channels' ? (
                            <ChannelsList channels={displayedChannels} loading={loading} onOpen={fetchChannel} onSubscribe={requestSubscribe} onCreateNew={() => setShowChannelForm(true)} />
                        ) : (
                            <div>
                                {activeTab === 'community' ? <CommunityComposer avatar={user && user.avatar} caption={caption} setCaption={setCaption} pollOptions={pollOptions} setPollOptions={setPollOptions} posting={posting} onSubmit={() => submitPost(null, 'community')} /> : <div className="padding-4 px-4 py-3 border-b border-[#27333b]">
                            <div data-ducor-composer><CheetChatComposer avatar={user && user.avatar} caption={caption} setCaption={setCaption} media={media} setMedia={setMedia} preview={preview} fileRef={fileRef} posting={posting} premiumTier={getPremiumTier(user)} onUpgrade={showPremiumUpgrade} earnByDefault={user?.uiPreferences?.socialMonetizePosts} defaultArticleMode={activeTab === 'news'} onSubmit={options => submitPost(null, options)} /></div>
                                </div>}
                                {loading ? <CheetChatLoading /> : displayedPosts.length ? displayedPosts.map((post, postIndex) => (
                                    <div key={`${post.id}-${postIndex}`} ref={post.id === highlightedPostId && postIndex === 0 ? highlightedRef : null} style={post.id === highlightedPostId && postIndex === 0 ? { outline: '2px solid #ff6a3d' } : {}}>
                                        <TweetCard post={post} currentUser={user} token={token}
                                            onLike={() => likePost(post.id)} onRetweet={() => retweetPost(post.id)}
                                            onShare={count => sharePost(post.id, false, count)} onShareToChat={onShareToChat} onDelete={() => deletePost(post.id)}
                                            onEdited={updated => updateCachedFeed(activeTab, items => items.map(item => item.id === updated.id ? updated : item))}
                                            onFollow={() => toggleFollow(post.user.id)} onOpenProfile={openProfile} onPollVote={index => votePoll(post.id, index)} />
                                    </div>
                                )) : <CheetChatEmptyState text={activeTab === 'following' ? 'Follow people to build your feed.' : activeTab === 'news' ? 'No articles yet. Publish a source-backed story.' : 'No posts match your search.'} />}
                                {nextFeedCursorRef.current.get(feedCacheKey(user?.id, activeTab)) && (
                                    <div className="flex justify-center border-t border-[#27333b] px-4 py-5">
                                        <button
                                            type="button"
                                            onClick={loadMorePosts}
                                            disabled={loadingMore}
                                            className="rounded-full border border-white/15 bg-white/5 px-5 py-2 text-sm font-semibold text-[#e7e9ea] transition hover:bg-white/10 disabled:opacity-60"
                                        >
                                            {loadingMore ? 'Loading more posts…' : 'Load older posts'}
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Mobile bottom nav */}
                    <nav className="flex md:hidden items-center border-t border-[#27333b] flex-shrink-0 bg-black py-1">
                        {[
                            { icon: <HomeIcon className="w-6 h-6" />, action: () => { setSelectedChannel(null); setActiveTab('for-you'); } },
                            { icon: <NewspaperIcon className="w-6 h-6" />, action: () => { setSelectedChannel(null); setActiveTab('news'); } },
                            { icon: <ChartBarIcon className="w-6 h-6" />, action: () => { setSelectedChannel(null); setActiveTab('community'); } },
                            { icon: <UsersIcon className="w-6 h-6" />, action: () => { setSelectedChannel(null); setActiveTab('channels'); } },
                            { icon: user && user.avatar ? <img src={user.avatar} alt="" className="w-6 h-6 rounded-full object-cover" /> : <UserCircleIcon className="w-6 h-6" />, action: () => openProfile(user.id) },
                        ].map((btn, i) => (
                            <button key={i} onClick={btn.action} className="flex-1 flex justify-center py-2.5 bg-transparent border-none cursor-pointer text-[#e7e9ea] hover:opacity-85">
                                {btn.icon}
                            </button>
                        ))}
                    </nav>
                </main>

                {/* RIGHT SIDEBAR */}
                <aside className="hidden lg:flex flex-col w-[290px] xl:w-[350px] flex-shrink-0 p-4 h-full overflow-y-auto space-y-4 border-[#27333b]">
                    <div className="flex items-center gap-3 px-4 py-2.5 rounded-full bg-[#202327]">
                        <MagnifyingGlassIcon className="w-5 h-5 text-[#71767b] flex-shrink-0" />
                        <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="Search"
                            className="bg-transparent border-none outline-none text-[15px] text-[#e7e9ea] flex-1" />
                    </div>

                    <div className="rounded-2xl bg-[#16181c] overflow-hidden border border-[#27333b]/40">
                        <h2 className="px-4 py-3 font-extrabold text-lg text-[#e7e9ea]">Trends for you</h2>
                        <div className="max-h-[330px] overflow-y-auto overscroll-contain">{loadingTrends ? <p className="px-4 py-3 text-sm text-[#71767b]">Loading current trends…</p> : trends.length ? trends.map((t, i) => (
                            <button key={i} className="w-full px-4 py-3 bg-transparent border-none cursor-pointer text-left border-t border-[#27333b] hover:bg-white/5 transition-colors"
                                onClick={() => { setSelectedChannel(null); setActiveTab('for-you'); setSearchQuery(t.tag); }}>
                                <p style={{ fontSize: 12, color: '#71767b' }}>Trending · {t.posts} posts</p>
                                <p style={{ fontWeight: 700, fontSize: 15, color: '#e7e9ea', margin: '2px 0' }}>{t.tag}</p>
                            </button>
                        )) : <p className="px-4 py-3 text-sm text-[#71767b]">Trends will appear as people share posts with hashtags.</p>}</div>
                    </div>

                    <WhoToFollow token={token} onOpenProfile={openProfile} onFollow={toggleFollow} />
                </aside>
            </div>

            {/* Mobile FAB */}
            <button onClick={() => { setSelectedChannel(null); setActiveTab('for-you'); }}
                className="md:hidden fixed bottom-16 right-4 w-14 h-14 rounded-full flex items-center justify-center shadow-2xl bg-[#ff6a3d] text-white hover:bg-[#ea5129] transition-colors border-none cursor-pointer z-40"
            >
                <PlusIcon className="w-6 h-6" />
            </button>

            {/* Space Creation Modal */}
            {premiumPrompt && (
                <div className="fixed inset-0 z-[180] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" onClick={() => setPremiumPrompt(false)}>
                    <div onClick={event => event.stopPropagation()} className="w-full max-w-md rounded-3xl border border-violet-400/25 bg-gradient-to-br from-[#1b1230] to-[#10131d] p-6 text-center shadow-2xl">
                        <SparklesIcon className="mx-auto h-12 w-12 text-violet-300" />
                        <h2 className="mt-3 text-2xl font-black text-white">{premiumPromptReason === 'video' ? 'Share longer videos' : premiumPromptReason === 'article' ? 'Write long-form articles' : 'Your post limit is reached'}</h2>
                        <p className="mt-2 text-sm leading-6 text-gray-300">{premiumPromptReason === 'video' ? 'Your plan controls video length: Basic supports up to 5 minutes, Medium 15 minutes, and Max 30 minutes.' : premiumPromptReason === 'article' ? 'Long-form articles are included with Medium and Max. Your plan sets the maximum article length.' : 'Choose the plan that fits you: Basic includes 10 posts and 5 Reels daily, Medium includes 30 posts and 10 Reels, and Max includes 100 posts and 25 Reels daily.'}</p>
                        <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                            {premiumPlans.map(plan => <button type="button" key={plan.code} onClick={() => setSelectedPremiumPlan(plan.code)} className={`rounded-xl border p-3 text-left ${selectedPremiumPlan === plan.code ? 'border-violet-300 bg-violet-400/20' : 'border-white/10 bg-white/5'}`}>
                                <span className="block text-xs font-bold text-white">{plan.name}</span><span className="mt-1 block text-sm font-black text-white">₹{plan.amount.toLocaleString('en-IN')}</span><span className="text-[10px] text-gray-400">{plan.period === 'yearly' ? 'per year' : 'per month'}</span><span className="mt-2 block text-[10px] leading-4 text-gray-300">{(plan.features || []).slice(0, 2).join(' · ')}</span>
                            </button>)}
                        </div>
                        <button disabled={premiumBuying || !premiumCheckoutEnabled || !premiumPlans.length} onClick={() => buyPremium(false)} className="mt-3 w-full rounded-xl bg-violet-500 py-3.5 text-sm font-black text-white hover:bg-violet-400 disabled:opacity-60">{!premiumCheckoutEnabled ? 'Checkout unavailable' : premiumBuying ? 'Opening secure checkout…' : `Pay via UPI · ₹${(premiumPlans.find(plan => plan.code === selectedPremiumPlan)?.amount || 0).toLocaleString('en-IN')}`}</button>
                        <button disabled={premiumBuying || !premiumPlans.find(plan => plan.code === selectedPremiumPlan)?.autopayEnabled} onClick={() => buyPremium(true)} className="mt-2 w-full rounded-xl border border-violet-300/30 py-3.5 text-sm font-black text-violet-100 hover:bg-violet-400/10 disabled:opacity-50">{premiumPlans.find(plan => plan.code === selectedPremiumPlan)?.autopayEnabled ? 'Set up UPI AutoPay' : 'UPI AutoPay unavailable for this plan'}</button>
                        <p className="mt-3 text-[11px] leading-4 text-gray-400">The backend verifies each payment with Razorpay before Premium access is granted.</p>
                        <button onClick={() => setPremiumPrompt(false)} className="mt-3 text-sm font-semibold text-gray-400">Maybe later</button>
                    </div>
                </div>
            )}

            {showChannelForm && (
                <div style={{ position: 'fixed', inset: 0, zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(4px)' }}>
                    <form onSubmit={createChannel} style={{ width: '100%', maxWidth: 480, background: '#000', border: '1px solid #27333b', borderRadius: 16, padding: 24, boxShadow: '0 16px 64px rgba(0,0,0,0.8)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                            <h2 style={{ fontWeight: 800, fontSize: 20 }}>Create a Space</h2>
                            <button type="button" onClick={() => setShowChannelForm(false)} style={{ padding: 8, borderRadius: '50%', background: 'transparent', border: 'none', cursor: 'pointer', color: '#e7e9ea' }}><XMarkIcon style={{ width: 20, height: 20 }} /></button>
                        </div>
                        <input value={channelForm.name} onChange={e => setChannelForm(p => ({ ...p, name: e.target.value }))} placeholder="Space name" required
                            style={{ width: '100%', borderRadius: 8, padding: '12px 16px', fontSize: 16, outline: 'none', background: '#202327', border: '1px solid #333639', color: '#e7e9ea', marginBottom: 12, boxSizing: 'border-box' }} />
                        <textarea value={channelForm.description} onChange={e => setChannelForm(p => ({ ...p, description: e.target.value }))} placeholder="Description" rows={3}
                            style={{ width: '100%', borderRadius: 8, padding: '12px 16px', fontSize: 14, outline: 'none', background: '#202327', border: '1px solid #333639', color: '#e7e9ea', resize: 'none', marginBottom: 12, boxSizing: 'border-box' }} />
                        <input ref={coverRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={e => setChannelForm(p => ({ ...p, cover: e.target.files && e.target.files[0] ? e.target.files[0] : null }))} />
                        <button type="button" onClick={() => coverRef.current && coverRef.current.click()}
                            style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '12px', borderRadius: 8, background: 'transparent', border: '1px solid #27333b', cursor: 'pointer', color: '#e7e9ea', fontSize: 14, marginBottom: 12 }}>
                            <PhotoIcon style={{ width: 20, height: 20 }} />{channelForm.cover ? channelForm.cover.name : 'Add cover photo'}
                        </button>
                        <button style={{ width: '100%', padding: '12px', borderRadius: 9999, fontWeight: 700, fontSize: 16, background: '#ff6a3d', color: '#fff', border: 'none', cursor: 'pointer' }}
                            onMouseEnter={e => e.currentTarget.style.background = '#ea5129'}
                            onMouseLeave={e => e.currentTarget.style.background = '#ff6a3d'}>
                            Create Space
                        </button>
                    </form>
                </div>
            )}
        </div>
    );
};

export default Social;
