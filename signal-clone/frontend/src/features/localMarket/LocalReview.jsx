import { useState } from 'react';
import axios from 'axios';
import './localMarket.css';

const path = '/api/admin/local/listings';

export default function LocalReview({ adminToken }) {
    const [rows, setRows] = useState(null);
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const headers = { Authorization: `Bearer ${adminToken}` };
    async function perform(operation) {
        setBusy(true); setMessage('');
        try { await operation(); }
        catch (error) { setMessage(error.response?.data?.error || 'The review action failed.'); }
        finally { setBusy(false); }
    }
    return <section className="lm-review">
        <h2>Local marketplace verification</h2>
        <button disabled={busy} onClick={() => perform(async () => setRows((await axios.get(path, { headers })).data.listings))}>Load pending listings</button>
        {message && <p role="status">{message}</p>}
        {rows?.length === 0 && <p>No pending listings.</p>}
        <div className="lm-grid">{rows?.map(row => <article key={row.id}>
            <h3>{row.name}</h3><p>{row.category} · {row.city} · User #{row.ownerId}</p>
            <p>{row.description}</p>
            <nav>{row.documents.map(kind => <button key={kind} disabled={busy} onClick={() => perform(async () => {
                const result = await axios.get(`${path}/${row.id}/documents/${kind}`, { headers, responseType: 'blob' });
                const url = URL.createObjectURL(result.data);
                const link = document.createElement('a');
                link.href = url;
                const filename = result.headers['content-disposition']?.match(/filename="?([^";]+)/)?.[1];
                link.download = filename || kind;
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            })}>Download {kind.replaceAll('_', ' ')}</button>)}</nav>
            <form onSubmit={event => {
                event.preventDefault();
                const note = new FormData(event.currentTarget).get('note');
                const decision = event.nativeEvent.submitter?.value;
                if (!decision || (decision === 'rejected' && !note.trim())) {
                    setMessage('Enter a reason before rejecting a listing.'); return;
                }
                perform(async () => {
                    await axios.patch(`${path}/${row.id}`, { decision, note }, { headers });
                    setRows(previous => previous.filter(item => item.id !== row.id));
                    setMessage('Review saved.');
                });
            }}>
                <textarea name="note" aria-label="Review note" placeholder="Review note" maxLength={500} />
                <nav><button disabled={busy} value="approved">Approve</button><button disabled={busy} value="rejected">Reject</button></nav>
            </form>
        </article>)}</div>
    </section>;
}
