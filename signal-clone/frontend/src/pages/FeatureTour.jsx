import { useState } from 'react';
import {
    ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, BellIcon, ChatBubbleLeftRightIcon,
    ChevronDownIcon, ClockIcon, LanguageIcon, LinkIcon, LockClosedIcon, MagnifyingGlassIcon,
    MicrophoneIcon, MusicalNoteIcon, PaperClipIcon, PencilSquareIcon, ShoppingBagIcon,
    SparklesIcon, UserCircleIcon, VideoCameraIcon,
} from '@heroicons/react/24/outline';
import './featureTour.css';

const catalog = [
    ['Chat', ChatBubbleLeftRightIcon, 'Private & group chats', 'Chat one-to-one or make a group for friends, family, or a class.', 'Open Chats and select a contact, or choose New Group, add members, and name the group.'],
    ['Chat', PaperClipIcon, 'Rich attachments', 'Send photos, files, voice notes, and location from chat.', 'Open the attachment menu in a conversation and choose what to send.'],
    ['Chat', ClockIcon, 'Schedule messages', 'Prepare a message for a later date and time.', 'Compose the message, open the scheduling option, and confirm the delivery time.'],
    ['Chat', LanguageIcon, 'Translate messages', 'Read supported languages in a translation you can understand.', 'Open a message’s actions and choose Translate.'],
    ['Chat', BellIcon, 'Bell nudges', 'Ring an online contact with a short text or voice clip in a one-to-one chat.', 'Open Contact Info, expand Bell, and enter a message or record audio before sending.'],
    ['Chat', PencilSquareIcon, 'Live Note & shared drawing', 'Share a typing preview or sketch an idea together on a shared board.', 'Enable Live Note from Contact Info to share typing. Open Draw in the conversation for the board.'],
    ['Chat', LockClosedIcon, 'Encrypted messages & Snap Mode', 'Private chat uses end-to-end encryption. Snap Mode supports temporary conversations and direct file sharing on compatible devices.', 'Open chat settings for Snap Mode or disappearing-message controls. Keep both devices connected during a direct transfer.'],
    ['Calls', VideoCameraIcon, 'Audio & HD video calls', 'Talk one-to-one or with a group. Video quality depends on your camera and connection.', 'Open a chat, select audio or video, and allow access to the microphone or camera as required.'],
    ['Calls', LinkIcon, 'Guest call links', 'Invite people to a call through a link. Guests can request to join without an account.', 'Create a link under Settings → Call Links, copy it, and admit guests from the waiting list.'],
    ['Calls', MusicalNoteIcon, 'Custom ringtones', 'Give a chat its own call sound with a preset or uploaded audio.', 'Open Contact Info → Custom Tone & Ringtones to choose, upload, or preview a sound.'],
    ['Create', PencilSquareIcon, 'Daily work & social posts', 'Share project progress, ideas, photos, and milestones with your audience.', 'Open Social and compose a post. Use replies, reactions, and reposts to continue the conversation.'],
    ['Create', VideoCameraIcon, 'Reels & reactions', 'Create short videos with captions or music, and react to videos from other creators.', 'Open Reels, choose Create, then record or upload a video.'],
    ['Create', MicrophoneIcon, 'PodLive & classes', 'Host a live discussion or class, invite speakers, and talk with your audience. Creator monetization depends on eligibility.', 'Open PodLive to browse sessions, start a live room, or publish a video in Creator Studio.'],
    ['Create', UserCircleIcon, 'Profile, status & display pictures', 'Personalize your profile, share status updates, and use animated avatars or badges where available.', 'Open your profile or status editor. Check the available avatar effects and audience settings before sharing.'],
    ['AI', SparklesIcon, 'AI grammar & smart tone', 'Review grammar, rewrite drafts, and get suggested replies.', 'Open the AI tools in the chat composer and review any suggestion before sending.'],
    ['AI', SparklesIcon, 'AI Smart Space & companion', 'Organize tasks, reminders, and follow-ups, or use the companion to brainstorm and practise.', 'Open AI Smart Space for your brief, or Saskat AI for a text or supported voice conversation.'],
    ['Local', ShoppingBagIcon, 'Local jobs, services & shops', 'Explore available worker profiles, rentals, and neighborhood storefronts. Listings depend on your area.', 'Open Local Marketplace for services or rentals, or Shopping to browse products and contact a seller.'],
];

const scenes = [
    ['Chat', 'chat.jpg', 'Private chat with message translation', ChatBubbleLeftRightIcon],
    ['Create', 'social.jpg', 'Ducor social feed', VideoCameraIcon],
    ['AI', 'smart.jpg', 'Smart tools in the Ducor chat composer', SparklesIcon],
];
const posters = [
    ['shared-board', 'Real-Time Shared Board'], ['bell-nudges', 'Bell Nudges'],
    ['animated-profiles', 'Special Status & Animated DPs'], ['ai-grammar', 'AI Grammar & Smart Tone'],
    ['private-group-chats', 'Private & Group Chats'], ['guest-call-links', 'Guest Call Links'],
    ['hd-video', 'HD Video Calling'], ['live-typing', 'Live Note & Typing'],
    ['create-group', 'Create a Group'], ['schedule-messages', 'Schedule Messages'],
    ['snap-mode', 'Snap Mode'], ['translation', 'Message Translation'],
    ['rich-attachments', 'Rich Chat Attachments'], ['daily-work', 'Share Daily Work'],
    ['reels', 'Reels & Reactions'], ['live-podcasts', 'Live Podcasts'],
    ['ai-smart-space', 'AI Smart Space'], ['ai-companion', 'AI Companion'],
    ['online-shop', 'Open an Online Shop'], ['nearby-jobs', 'Find Nearby Work'],
];

const categories = ['All', 'Chat', 'Calls', 'Create', 'AI', 'Local'];

export default function FeatureTour() {
    const [scene, setScene] = useState(0);
    const [category, setCategory] = useState('All');
    const [query, setQuery] = useState('');
    const [, image, alt, SceneIcon] = scenes[scene];
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const results = catalog.filter(([group, , ...copy]) => (category === 'All' || group === category) &&
        words.every(word => [group, ...copy].join(' ').toLowerCase().includes(word)));

    return (
        <main className="feature-tour">
            <header className="tour-nav tour-shell">
                <a className="tour-brand" href="/login"><img src="/ducor-lion-mark.svg" alt="" width="34" height="34" />Ducor</a>
                <nav aria-label="Tour navigation"><a href="#posters">Posters</a><a href="#catalog">Features</a><a href="/login?mode=login">Log in</a></nav>
            </header>
            <section className="tour-hero tour-shell">
                <div className="tour-intro">
                    <p className="tour-kicker">DUCOR FEATURE TOUR</p>
                    <h1>Get to know <em>Ducor.</em></h1>
                    <p>Explore private chats, calls, creator tools, AI and local shopping. Find what each feature does and where to start.</p>
                    <div className="tour-actions">
                        <a className="tour-primary" href="#posters">View feature posters <ArrowDownIcon aria-hidden="true" /></a>
                        <a className="tour-secondary" href="/signup">Create account <ArrowRightIcon aria-hidden="true" /></a>
                    </div>
                </div>
                <div className="tour-showcase" aria-label="Product preview">
                    <div className="tour-stage">
                        <div className="tour-orbit" aria-hidden="true" />
                        <div className="tour-phone"><img src={`/marketing/${image}`} alt={alt} width="260" height="520" /></div>
                        <div className="tour-float tour-float-main" aria-hidden="true"><SceneIcon /></div>
                        <div className="tour-float tour-float-lock" aria-hidden="true"><LockClosedIcon /></div>
                    </div>
                    <div className="tour-scene-picker" aria-label="Choose preview">
                        <button type="button" aria-label="Previous preview" onClick={() => setScene((scene + scenes.length - 1) % scenes.length)}><ArrowLeftIcon aria-hidden="true" /></button>
                        {scenes.map(([label], index) => <button key={label} type="button" aria-pressed={index === scene} onClick={() => setScene(index)}>{label}</button>)}
                        <button type="button" aria-label="Next preview" onClick={() => setScene((scene + 1) % scenes.length)}><ArrowRightIcon aria-hidden="true" /></button>
                    </div>
                </div>
            </section>
            <section className="tour-posters tour-shell" id="posters" aria-labelledby="tour-posters-title">
                <h2 id="tour-posters-title">Feature posters</h2>
                <div className="tour-poster-grid">
                    {posters.map(([slug, title]) => (
                        <a key={slug} className="tour-poster" href={`/marketing/tour/${slug}.webp`}
                            aria-label={`Open poster: ${title}`}>
                            <img src={`/marketing/tour/${slug}.webp`} alt="" width="760" height="1362" loading="lazy" decoding="async" />
                            <span>{title} <ArrowRightIcon aria-hidden="true" /></span>
                        </a>
                    ))}
                </div>
            </section>
            <section className="tour-library tour-shell" id="catalog" aria-labelledby="tour-catalog-title">
                <div className="tour-library-head">
                    <h2 id="tour-catalog-title">Explore features</h2>
                    <label className="tour-search"><MagnifyingGlassIcon aria-hidden="true" />
                        <input type="search" aria-label="Search features" placeholder="Search features" value={query} onChange={event => setQuery(event.target.value)} />
                    </label>
                </div>
                <div className="tour-filters" role="group" aria-label="Feature categories">
                    {categories.map(group => <button type="button" key={group} aria-pressed={category === group} onClick={() => setCategory(group)}>{group}</button>)}
                </div>
                <p className="tour-result-count" role="status">{results.length} {results.length === 1 ? 'feature' : 'features'}</p>
                <div className="tour-grid">
                    {results.map(([group, Icon, title, summary, instructions]) => (
                        <details className="tour-card" key={title} data-group={group}>
                            <summary><span className="tour-card-icon"><Icon aria-hidden="true" /></span>
                                <span className="tour-card-copy"><strong>{title}</strong><span>{summary}</span></span>
                                <ChevronDownIcon className="tour-chevron" aria-hidden="true" />
                            </summary>
                            <div className="tour-how"><strong>How to use it</strong><p>{instructions}</p></div>
                        </details>
                    ))}
                </div>
                {!results.length && <p className="tour-empty">No matching features. Try a different search or category.</p>}
            </section>
            <footer className="tour-footer tour-shell"><span>Ducor</span><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/shopping">Browse shops</a></footer>
        </main>
    );
}
