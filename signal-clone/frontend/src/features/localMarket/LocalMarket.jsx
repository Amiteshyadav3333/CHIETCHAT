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

const profileFields = [
    ['area', 'Locality or service area', 100],
    ['skills', 'Skills or services', 240],
    ['experience', 'Experience or qualifications', 160],
    ['availability', 'Availability', 160],
    ['credentials', 'Professional registration or certifications', 240],
    ['vehicle', 'Vehicle model, year and seats', 160],
    ['terms', 'Pricing, deposit and booking terms', 500],
];

function ListingForm({ item, categories, busy, onSave, onCancel }) {
    const details = item?.details || {};
    return <form className="lm-form" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = fieldsOf(event);
        onSave({
            ...fields,
            dailyPaise: Math.round(Number(fields.rate) * 100),
            publicRequested: fields.visibility === 'public',
            portfolio: fields.portfolio.split(/\r?\n/).map(link => link.trim()).filter(Boolean),
        }).then(saved => { if (saved && !item) form.reset(); });
    }}>
        <h2>{item ? 'Edit marketplace profile' : 'Create marketplace profile'}</h2>
        <label>Profile or listing name<input name="name" maxLength={80} defaultValue={item?.name} required /></label>
        {item ? <p>{item.category}</p> : <label>Category<select name="category" required>
            <option value="">Select category</option>{categories.map(category => <option key={category}>{category}</option>)}
        </select></label>}
        <label>City<input name="city" maxLength={80} defaultValue={item?.city} required /></label>
        <label>About your service or vehicle<textarea name="description" maxLength={1000} defaultValue={item?.description} required /></label>
        <label>Daily booking rate (₹)<input name="rate" type="number" min="1" max="100000" step="0.01" defaultValue={item ? item.dailyPaise / 100 : ''} required /></label>
        {profileFields.map(([key, label, length]) => <label key={key}>{label}
            <input name={key} maxLength={length} defaultValue={details[key]} />
        </label>)}
        <label>Work samples, videos or portfolio links<textarea name="portfolio" rows={4} maxLength={2504}
            placeholder="Up to five HTTPS links, one per line" defaultValue={details.portfolio?.join('\n')} /></label>
        <label>Visibility<select name="visibility" defaultValue={item?.publicRequested ? 'public' : 'private'}>
            <option value="private">Private</option><option value="public">Public after verification</option>
        </select></label>
        <nav><button disabled={busy} className="lm-primary">{item ? 'Save changes' : 'Create profile'}</button>
            {item && <button type="button" onClick={onCancel}>Cancel</button>}
        </nav>
    </form>;
}

function ListingDetails({ item }) {
    const details = item.details || {};
    return <>
        <small>{item.category} · {item.city}</small>
        <h2>{item.name}</h2>
        <p>{item.description}</p>
        <strong>{money(item.dailyPaise)} / day</strong>
        <dl className="lm-profile-details">{profileFields.filter(([key]) => details[key]).map(([key, label]) =>
            <div key={key}><dt>{key === 'credentials' ? 'Provider-listed credentials' : label}</dt><dd>{details[key]}</dd></div>
        )}</dl>
        {!!details.portfolio?.length && <section><h3>Portfolio</h3><ul>{details.portfolio.map((link, index) =>
            <li key={`${link}-${index}`}><a href={link} target="_blank" rel="noopener noreferrer">{link}</a></li>
        )}</ul></section>}
    </>;
}

export function LocalMarket({ user, onClose, onChat }) {
    const [group, setGroup] = useState('all');
    const [view, setView] = useState('discover');
    const [loading, setLoading] = useState(true);
    const [data, setData] = useState({ listings: [], mine: [], categories: [] });
    const [bookings, setBookings] = useState([]);
    const [selected, setSelected] = useState(null);
    const [editing, setEditing] = useState(null);
    const [bookingOpen, setBookingOpen] = useState(false);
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

    async function action(path, body, success, method = 'post') {
        setBusy(true); setNotice('');
        try {
            await axios[method](`${base}/${path}`, body);
            setSelected(null); setEditing(null); setNotice(success);
            await reload();
            return true;
        } catch (error) {
            setNotice(errorMessage(error));
        } finally { setBusy(false); }
    }

    async function openListing(item) {
        setBusy(true); setNotice('');
        try {
            const { data } = await axios.post(`${base}/listings/${item.id}`);
            setSelected(data.listing);
            setBookingOpen(false);
        } catch (error) { setNotice(errorMessage(error)); }
        finally { setBusy(false); }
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
        <nav>{[['all', 'All'], ['work', 'Workers & drivers'], ['rentals', 'Vehicle rentals'], ['professionals', 'Professionals & creators']].map(([key, label]) =>
            <button key={key} aria-pressed={group === key} disabled={busy || paying} onClick={() => {
                setSelected(null); setEditing(null); setFilter({}); setGroup(key); setNotice('');
            }}>{label}</button>)}</nav>
        <nav>{[['discover', 'Discover'], ['mine', 'My profiles'], ['bookings', 'Bookings']].map(([key, label]) =>
            <button key={key} aria-pressed={view === key} disabled={busy || paying} onClick={() => {
                setView(key); setNotice(''); setSelected(null); setEditing(null);
            }}>{label}</button>)}</nav>
        {notice && <p className="lm-notice" role="status">{notice}</p>}
        {loading ? <p>Loading…</p> : <>
            {view === 'discover' && !selected && <>
                <form className="lm-filter" key={group} onSubmit={event => { event.preventDefault(); setFilter(fieldsOf(event)); }}>
                    <input name="q" aria-label="Search marketplace" placeholder="Car rental, home help, software engineer…" maxLength={100} defaultValue={filter.q} />
                    <input name="city" aria-label="City" placeholder="City" maxLength={80} defaultValue={filter.city} />
                    <select name="category" aria-label="Category" defaultValue={filter.category || ''}><option value="">All categories</option>{data.categories.map(item => <option key={item}>{item}</option>)}</select>
                    <button type="submit">Find</button>
                </form>
                {!data.listings.length && <p>No verified listings found.</p>}
                <div className="lm-grid">{data.listings.map(item => <article key={item.id}>
                    <small>Verified listing</small>
                    <ListingDetails item={item} />
                    <nav><button disabled={busy} className="lm-primary" onClick={() => openListing(item)}>View profile</button></nav>
                </article>)}</div>
            </>}
            {view === 'discover' && selected && !bookingOpen && <article className="lm-form">
                <button onClick={() => setSelected(null)}>Back to results</button>
                <ListingDetails item={selected} />
                {!mine(selected.ownerId) && <nav>
                    <button onClick={async () => { if (!await onChat(selected.ownerId, selected.name)) setNotice('Could not open chat.'); }}>Message</button>
                    <button className="lm-primary" onClick={() => setBookingOpen(true)}>{selected.isRental ? 'Request rental' : 'Request hire'}</button>
                </nav>}
            </article>}
            {view === 'discover' && selected && bookingOpen && <form className="lm-form" onSubmit={event => {
                event.preventDefault(); action('bookings', { ...fieldsOf(event), listingId: selected.id }, 'Request sent.');
            }}>
                <h2>{selected.name}</h2><p>{money(selected.dailyPaise)} / day</p>
                <label>Start date<input type="date" name="starts" required /></label>
                <label>End date<input type="date" name="ends" required /></label>
                <nav><button type="button" onClick={() => setBookingOpen(false)}>Back</button><button disabled={busy} className="lm-primary">Send request</button></nav>
            </form>}
            {view === 'mine' && <>
                <ListingForm key={editing?.id || group} item={editing} categories={data.categories} busy={busy}
                    onCancel={() => setEditing(null)}
                    onSave={fields => editing
                        ? action(`listings/${editing.id}`, fields, 'Profile updated.', 'patch')
                        : action('listings', fields, 'Profile created. Submit documents for verification when ready.')} />
                <div className="lm-grid">{data.mine.map(item => <article key={item.id}>
                    <small>{title(item.status)} · {item.active ? 'Public' : item.publicRequested ? 'Public after verification' : 'Private'}</small>
                    <ListingDetails item={item} />
                    <p>{item.visitors ?? 0} unique profile visitors</p>
                    {item.note && <p>{item.note}</p>}
                    <nav><button disabled={busy} onClick={event => {
                        setEditing(item);
                        event.currentTarget.closest('main')?.scrollTo({ top: 0 });
                    }}>Edit profile</button>
                        <button disabled={busy} onClick={() => action(`listings/${item.id}`, { publicRequested: !item.publicRequested },
                            item.publicRequested ? 'Profile is private.' : item.status === 'approved' ? 'Profile is public.' : 'Profile will be public after verification.', 'patch')}>
                            {item.publicRequested ? 'Make private' : 'Make public'}
                        </button>
                    </nav>
                    {['draft', 'rejected'].includes(item.status) && <form className="lm-form" onSubmit={event => {
                        event.preventDefault(); action(`listings/${item.id}/review`, new FormData(event.currentTarget), 'Documents submitted for review.');
                    }}>
                        <p>PDF, JPG or PNG, up to 1 MB per file.</p>
                        {item.required.map(kind => <label key={kind} className="capitalize">{title(kind)}<input type="file" name={kind}
                            accept=".pdf,.jpg,.jpeg,.png" required /></label>)}
                        <button disabled={busy}>Submit for verification</button>
                    </form>}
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
