import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { getRazorpayUpiCheckoutConfig, getRazorpayUpiPrefill } from '../../utils/razorpayCheckout';
import './localMarket.css';

const base = '/api/business/local';
const money = paise => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);
const errorMessage = error => error.response?.data?.error || error.message || 'Please try again.';
const title = value => value.replaceAll('_', ' ');
const fieldsOf = event => Object.fromEntries(new FormData(event.currentTarget));
let checkoutScript;
function loadCheckout() {
    if (window.Razorpay) return Promise.resolve();
    checkoutScript ||= new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://checkout.razorpay.com/v1/checkout.js';
        script.onload = resolve;
        script.onerror = () => { script.remove(); reject(new Error('Secure checkout could not load.')); };
        document.head.append(script);
    }).catch(error => { checkoutScript = null; throw error; });
    return checkoutScript;
}

function Panel({ label, close, children }) {
    return <section className="lm-panel" role="dialog" aria-modal="true" aria-label={label}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close(); } }}>
        <header><h1>{label}</h1><button onClick={close}>Close</button></header>
        <main>{children}</main>
    </section>;
}

export function LocalMarket({ user, onClose, onChat }) {
    const [group, setGroup] = useState('work');
    const [view, setView] = useState('discover');
    const [loading, setLoading] = useState(true);
    const [data, setData] = useState({ listings: [], mine: [], categories: [] });
    const [bookings, setBookings] = useState([]);
    const [selected, setSelected] = useState(null);
    const [filter, setFilter] = useState({});
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const [paying, setPaying] = useState(false);
    const reload = useCallback(async (signal) => {
        if (view === 'bookings') {
            const { data: result } = await axios.get(`${base}/bookings`, { signal });
            if (!signal?.aborted) setBookings(result.bookings);
        } else {
            const { data: result } = await axios.get(`${base}/listings`, { params: { ...filter, group }, signal });
            if (!signal?.aborted) setData(result);
        }
    }, [filter, group, view]);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        reload(controller.signal).catch(error => { if (!controller.signal.aborted) setNotice(errorMessage(error)); })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [reload]);

    async function action(path, body, success) {
        setBusy(true); setNotice('');
        try {
            await axios.post(`${base}/${path}`, body);
            setSelected(null); setNotice(success);
            await reload();
            return true;
        } catch (error) {
            setNotice(errorMessage(error));
        } finally { setBusy(false); }
    }

    async function pay(booking) {
        setPaying(true); setNotice('');
        try {
            await loadCheckout();
            const { data: result } = await axios.post(`/api/marketplace/orders/${booking.orderId}/checkout`,
                { clientRequestId: `local-booking-${String(booking.id).padStart(12, '0')}` });
            const payment = result.payment;
            const instance = new window.Razorpay({
                key: result.checkout.keyId, order_id: payment.providerOrderId, amount: Math.round(payment.amount * 100),
                currency: payment.currency, name: 'CHIETCHAT', description: booking.name,
                prefill: getRazorpayUpiPrefill(user), config: getRazorpayUpiCheckoutConfig(),
                modal: { ondismiss: () => { setPaying(false); setNotice('Checkout closed. Refresh to check payment status.'); } },
                handler: async result => {
                    try {
                        const { data: verified } = await axios.post(`/api/payments/orders/${payment.id}/verify`, result);
                        setNotice(verified.status === 'captured' ? 'Payment confirmed.' : 'Awaiting payment confirmation.');
                        await reload();
                    } catch (error) { setNotice(errorMessage(error)); }
                    finally { setPaying(false); }
                },
            });
            instance.on('payment.failed', () => setNotice('Payment failed. Check the payment status before trying again.'));
            instance.open();
        } catch (error) {
            setNotice(errorMessage(error)); setPaying(false);
        }
    }

    const mine = id => String(id) === String(user?.id);
    return <Panel label="Local Marketplace" close={onClose}>
        <nav>{[['work', 'Workers & drivers'], ['rentals', 'Vehicle rentals']].map(([key, label]) =>
            <button key={key} aria-pressed={group === key} disabled={busy || paying} onClick={() => {
                setSelected(null); setFilter({}); setGroup(key); setNotice('');
            }}>{label}</button>)}</nav>
        <nav>{[['discover', 'Discover'], ['mine', 'My listings'], ['bookings', 'Bookings']].map(([key, label]) =>
            <button key={key} aria-pressed={view === key} disabled={busy || paying} onClick={() => {
                setView(key); setNotice(''); setSelected(null);
            }}>{label}</button>)}</nav>
        {notice && <p className="lm-notice" role="status">{notice}</p>}
        {loading ? <p>Loading…</p> : <>
            {view === 'discover' && !selected && <>
                <form className="lm-filter" key={group} onSubmit={event => { event.preventDefault(); setFilter(fieldsOf(event)); }}>
                    <input name="city" aria-label="City" placeholder="City" maxLength={80} />
                    <select name="category" aria-label="Category"><option value="">All categories</option>{data.categories.map(item => <option key={item}>{item}</option>)}</select>
                    <button type="submit">Find</button>
                </form>
                {!data.listings.length && <p>No verified listings found.</p>}
                <div className="lm-grid">{data.listings.map(item => <article key={item.id}>
                    <small>{item.category} · {item.city} · Verified</small><h2>{item.name}</h2><p>{item.description}</p>
                    <strong>{money(item.dailyPaise)} / day</strong>
                    {!mine(item.ownerId) && <nav>
                        <button onClick={async () => { if (!await onChat(item.ownerId, item.name)) setNotice('Could not open chat.'); }}>Message</button>
                        <button className="lm-primary" onClick={() => setSelected(item)}>{group === 'work' ? 'Request hire' : 'Request rental'}</button>
                    </nav>}
                </article>)}</div>
            </>}
            {view === 'discover' && selected && <form className="lm-form" onSubmit={event => {
                event.preventDefault(); action('bookings', { ...fieldsOf(event), listingId: selected.id }, 'Request sent.');
            }}>
                <h2>{selected.name}</h2><p>{money(selected.dailyPaise)} / day</p>
                <label>Start date<input type="date" name="starts" required /></label>
                <label>End date<input type="date" name="ends" required /></label>
                <nav><button type="button" onClick={() => setSelected(null)}>Back</button><button disabled={busy} className="lm-primary">Send request</button></nav>
            </form>}
            {view === 'mine' && <>
                <form className="lm-form" onSubmit={event => {
                    event.preventDefault(); const form = event.currentTarget; const fields = fieldsOf(event);
                    action('listings', { ...fields, dailyPaise: Math.round(Number(fields.rate) * 100) }, 'Draft created. Upload documents below.').then(saved => { if (saved) form.reset(); });
                }}>
                    <h2>{group === 'work' ? 'Create a work profile' : 'List a vehicle'}</h2>
                    <label>Name<input name="name" maxLength={80} required /></label>
                    <label>Category<select name="category" required><option value="">Select category</option>{data.categories.map(item => <option key={item}>{item}</option>)}</select></label>
                    <label>City<input name="city" maxLength={80} required /></label>
                    <label>Description<textarea name="description" maxLength={1000} required /></label>
                    <label>Daily rate (₹)<input name="rate" type="number" min="1" max="100000" step="0.01" required /></label>
                    <button disabled={busy} className="lm-primary">Save draft</button>
                </form>
                <div className="lm-grid">{data.mine.map(item => <article key={item.id}>
                    <small>{title(item.status)}{item.status === 'approved' && !item.active ? ' · Unpublished' : ''}</small>
                    <h2>{item.name}</h2>{item.note && <p>{item.note}</p>}
                    {['draft', 'rejected'].includes(item.status) && <form className="lm-form" onSubmit={event => {
                        event.preventDefault(); action(`listings/${item.id}/review`, new FormData(event.currentTarget), 'Documents submitted for review.');
                    }}>
                        <p>PDF, JPG or PNG, up to 1 MB per file.</p>
                        {item.required.map(kind => <label key={kind} className="capitalize">{title(kind)}<input type="file" name={kind}
                            accept=".pdf,.jpg,.jpeg,.png" required /></label>)}
                        <button disabled={busy}>Submit for verification</button>
                    </form>}
                    {item.active && <button disabled={busy} onClick={() => action(`listings/${item.id}/unpublish`, {}, 'Listing unpublished.')}>Unpublish</button>}
                </article>)}</div>
            </>}
            {view === 'bookings' && <>
                <button disabled={busy || paying} onClick={() => reload().catch(error => setNotice(errorMessage(error)))}>Refresh status</button>
                {!bookings.length && <p>No bookings yet.</p>}
                <div className="lm-grid">{bookings.map(item => <article key={item.id}>
                    <small>{mine(item.ownerId) ? 'Incoming' : 'Sent'} · {title(item.paymentStatus || item.status)}</small>
                    <h2>{item.name}</h2><p>{item.starts} to {item.ends}</p><strong>{money(item.totalPaise)}</strong>
                    <nav>
                        {mine(item.ownerId) && item.status === 'pending' && ['accepted', 'declined'].map(decision =>
                            <button disabled={busy} key={decision} onClick={() => action(`bookings/${item.id}/decision`, { decision }, 'Booking updated.')}>{decision === 'accepted' ? 'Accept' : 'Decline'}</button>)}
                        {(item.status === 'pending' || item.paymentStatus === 'awaiting_payment') &&
                            <button disabled={busy || paying} onClick={() => action(`bookings/${item.id}/decision`, { decision: 'cancelled' }, 'Booking cancelled.')}>Cancel</button>}
                        {mine(item.buyerId) && item.paymentStatus === 'awaiting_payment' &&
                            <button disabled={paying || busy} className="lm-primary" onClick={() => pay(item)}>Pay securely</button>}
                    </nav>
                </article>)}</div>
            </>}
        </>}
    </Panel>;
}

export function IndiaBrowser({ onClose }) {
    const [results, setResults] = useState([]);
    const [preview, setPreview] = useState(null);
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const search = async event => {
        event.preventDefault();
        const { q, category } = fieldsOf(event);
        setPreview(null); setResults([]); setNotice('');
        if (/^https:\/\//i.test(q.trim())) {
            try {
                const url = new URL(q.trim());
                if (!url.username && !url.password && url.origin !== window.location.origin) {
                    setPreview({ title: url.hostname, url: url.href });
                    return;
                }
            } catch {
                setNotice('Enter a valid HTTPS address.');
                return;
            }
        }
        setBusy(true);
        try {
            const { data } = await axios.post(`${base}/search`, { q, category });
            setResults(data.results.map(item => ({ ...item, photo: category === 'images' })));
            if (!data.results.length) setNotice('No results found.');
        } catch (error) { setNotice(errorMessage(error)); }
        finally { setBusy(false); }
    };
    const address = preview && new URL(preview.url);
    const youtubeId = address && (address.hostname === 'youtu.be' ? address.pathname.slice(1) :
        ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(address.hostname)
            ? address.searchParams.get('v') || address.pathname.match(/^\/(?:shorts|embed)\/([^/]+)/)?.[1] : '');
    const embed = /^[\w-]{11}$/.test(youtubeId || '') ? `https://www.youtube-nocookie.com/embed/${youtubeId}` : preview?.url;
    return <Panel label="IndiaSearch Browser" close={onClose}>
        <form className="lm-filter" onSubmit={search} autoComplete="off">
            <input name="q" placeholder="Search IndiaSearch or enter an HTTPS URL" aria-label="Search or enter an HTTPS URL" minLength={2} maxLength={2048} required />
            <select name="category" aria-label="Result type"><option value="all">Web</option><option value="images">Photos</option>
                <option value="videos">Videos</option><option value="news">News</option></select>
            <button className="lm-primary" disabled={busy}>Search</button>
        </form>
        <p role="status">{busy ? 'Searching…' : notice || 'Searches are cleared when you close this panel.'}</p>
        {preview ? <>
            <nav><button onClick={() => setPreview(null)}>Back to results</button>
                <a href={preview.url} target="_blank" rel="noreferrer">Open externally</a></nav>
            {preview.photo || /\.(png|jpe?g|gif|webp|avif)$/i.test(address.pathname) ?
                <img className="lm-media" alt={preview.title} src={preview.url} referrerPolicy="no-referrer" /> :
                /\.(mp4|webm|ogv)$/i.test(address.pathname) ?
                    <video className="lm-media" src={preview.url} controls playsInline /> :
                    <iframe key={embed} src={embed} title={preview.title} sandbox="allow-scripts allow-forms allow-presentation"
                        {...{ credentialless: '' }} referrerPolicy={youtubeId ? 'strict-origin-when-cross-origin' : 'no-referrer'} allowFullScreen />}
        </> : <div className="lm-grid">{results.map((item, index) => <article key={`${item.url}-${index}`}>
            <h2>{item.title}</h2><p>{item.snippet}</p><button onClick={() => setPreview(item)}>Open</button>
        </article>)}</div>}
    </Panel>;
}
