import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import {
    ArrowLeftIcon, GlobeAltIcon, MagnifyingGlassIcon, PhotoIcon, PlayCircleIcon, NewspaperIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import './indiaBrowser.css';

const categories = [
    ['all', 'All', GlobeAltIcon],
    ['images', 'Images', PhotoIcon],
    ['videos', 'Videos', PlayCircleIcon],
    ['news', 'News', NewspaperIcon],
];

function addressFor(value) {
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' && !url.username && !url.password && url.origin !== window.location.origin) return url;
    } catch {
        // Search terms and unsupported addresses are not embeddable URLs.
    }
    return null;
}

function ResultPreview({ result, onBack }) {
    const url = addressFor(result.url);
    if (!url) return <p role="alert">This address cannot be opened.</p>;
    const hosts = ['www.youtube.com', 'm.youtube.com', 'youtube.com'];
    const code = url.hostname === 'youtu.be' ? url.pathname.slice(1)
        : hosts.includes(url.hostname) && (url.searchParams.get('v') || url.pathname.match(/^\/(?:shorts|embed)\/([^/]+)/)?.[1]);
    const youtube = /^[\w-]{11}$/.test(code || '');
    const src = youtube ? `https://www.youtube-nocookie.com/embed/${code}` : url.href;
    return <section className="ib-preview" aria-label={result.title}>
        <div className="ib-preview-bar">
            <button type="button" onClick={onBack}><ArrowLeftIcon /> Back</button>
            <span>{url.hostname}</span>
            <a href={url.href} target="_blank" rel="noopener noreferrer">Open externally</a>
        </div>
        {result.photo || /\.(png|jpg|jpeg|gif|webp|avif)$/i.test(url.pathname)
            ? <img src={url.href} alt={result.title} referrerPolicy="no-referrer" />
            : /\.(mp4|webm|ogv)$/i.test(url.pathname)
                ? <video src={url.href} controls playsInline preload="metadata" />
                : <iframe key={src} src={src} title={result.title} sandbox="allow-scripts allow-forms allow-presentation"
                    {...{ credentialless: '' }} referrerPolicy={youtube ? 'strict-origin-when-cross-origin' : 'no-referrer'}
                    allow="fullscreen; encrypted-media" />}
    </section>;
}

export default function IndiaBrowser({ onClose }) {
    const inputRef = useRef(null);
    const pending = useRef(null);
    const [input, setInput] = useState('');
    const [category, setCategory] = useState('all');
    const [search, setSearch] = useState(null);
    const [preview, setPreview] = useState(null);

    useEffect(() => {
        const previous = document.activeElement;
        inputRef.current?.focus();
        return () => {
            pending.current?.abort();
            if (previous?.isConnected) previous.focus();
        };
    }, []);

    async function find(value, filter) {
        const q = value.trim();
        pending.current?.abort();
        setPreview(null);
        setInput(q);
        const address = addressFor(q);
        if (address) {
            setPreview({ url: address.href, title: address.hostname });
            setSearch(null);
            return;
        }
        if (q.length < 2 || q.length > 250) {
            setSearch({ q, error: 'Enter 2 to 250 search characters.' });
            return;
        }
        const controller = new AbortController();
        pending.current = controller;
        setSearch({ q, loading: true });
        try {
            const { data } = await axios.post('/api/business/local/search', { q, category: filter }, {
                signal: controller.signal, timeout: 52000,
            });
            if (controller.signal.aborted) return;
            if (!Array.isArray(data?.results)) throw new Error('Invalid search response');
            setSearch({ q, results: data.results.filter(item => addressFor(item?.url)), category: filter });
        } catch (error) {
            if (controller.signal.aborted) return;
            setSearch({ q, error: error.response?.data?.error || 'IndiaSearch could not load results. Try again.' });
        }
    }

    const hasContent = Boolean(search || preview);
    const tiles = search?.category === 'images' || search?.category === 'videos';

    return <section className="ib-shell" role="dialog" aria-modal="true" aria-label="IndiaSearch Browser"
        onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
        }}>
        <header className="ib-toolbar">
            <button type="button" className="ib-home-link" onClick={() => {
                pending.current?.abort(); setSearch(null); setInput(''); setPreview(null); setCategory('all'); inputRef.current?.focus();
            }}><GlobeAltIcon /> IndiaSearch</button>
            <button type="button" className="ib-icon" aria-label="Close Browser" onClick={onClose}><XMarkIcon /></button>
        </header>
        <main className={hasContent ? 'ib-main' : 'ib-main ib-landing'}>
            {!hasContent && <h1>India<span>Search</span></h1>}
            <form className="ib-search" onSubmit={event => { event.preventDefault(); find(input, category); }} autoComplete="off">
                <MagnifyingGlassIcon aria-hidden="true" />
                <input ref={inputRef} type="text" value={input} onChange={event => setInput(event.target.value)}
                    placeholder="Search the web or enter a URL" aria-label="Search IndiaSearch or enter an HTTPS URL" maxLength={2048} required />
                {input && <button type="button" className="ib-icon" aria-label="Clear search" onClick={() => {
                    setInput(''); inputRef.current?.focus();
                }}><XMarkIcon /></button>}
                <button type="submit" className="ib-submit">Search</button>
            </form>
            <nav className="ib-tabs" aria-label="Search categories">
                {categories.map(([key, label, Icon]) => <button type="button" key={key} aria-pressed={category === key}
                    onClick={() => { setCategory(key); if (search?.q) find(search.q, key); }}>
                    <Icon aria-hidden="true" /> {label}
                </button>)}
            </nav>
            {preview ? <ResultPreview result={preview} onBack={() => setPreview(null)} /> : <>
                {search?.loading && <p className="ib-state" role="status">Searching IndiaSearch…</p>}
                {search?.error && <div className="ib-state" role="alert">
                    <p>{search.error}</p>
                    {search.q.length >= 2 && search.q.length <= 250 &&
                        <button type="button" onClick={() => find(search.q, category)}>Try again</button>}
                </div>}
                {search?.results?.length === 0 && <p className="ib-state" role="status">No results found for “{search.q}”.</p>}
                {Boolean(search?.results?.length) && <div className={tiles ? 'ib-results ib-tiles' : 'ib-results'}>
                    {search.results.map((item, index) => <button type="button" className="ib-result" key={`${item.url}-${index}`}
                        onClick={() => setPreview({ ...item, photo: search.category === 'images' })}>
                        {tiles && (addressFor(item.thumbnail) || search.category === 'images') &&
                            <img src={addressFor(item.thumbnail)?.href || item.url} alt="" loading="lazy" referrerPolicy="no-referrer" />}
                        <small>{addressFor(item.url).hostname}</small>
                        <strong>{item.title}</strong>
                        {item.snippet && <span>{item.snippet}</span>}
                    </button>)}
                </div>}
            </>}
        </main>
    </section>;
}
