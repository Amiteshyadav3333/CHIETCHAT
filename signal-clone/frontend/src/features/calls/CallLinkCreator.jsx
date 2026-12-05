import { ClipboardDocumentIcon, LinkIcon, PaperAirplaneIcon, PhoneIcon, ShareIcon } from '@heroicons/react/24/outline';
import { useRef, useState } from 'react';
import axios from 'axios';

export default function CallLinkCreator({ token, onSend }) {
    const linkField = useRef(null);
    const [kind, setKind] = useState('video');
    const [link, setLink] = useState(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState('');

    async function create(event) {
        event.preventDefault();
        setBusy(true);
        setNotice('');
        try {
            const { data } = await axios.post('/api/call-links', { kind }, token ? {
                headers: { Authorization: `Bearer ${token}` },
            } : undefined);
            const host = new URL(`/call-link/${data.roomId}`, window.location.origin);
            const guest = new URL(host);
            guest.hash = data.invite;
            host.hash = 'host';
            setLink({ guest: guest.href, host: host.href, expires: data.expires });
        } catch (error) {
            setNotice(error.response?.data?.error || 'Could not create a call link.');
        } finally {
            setBusy(false);
        }
    }

    async function sendToChat() {
        setBusy(true);
        try {
            const sent = await onSend(link.guest);
            setNotice(sent ? 'Link sent to chat.' : 'Could not send the link. You can copy it instead.');
        } catch {
            setNotice('Could not send the link. You can copy it instead.');
        } finally {
            setBusy(false);
        }
    }

    async function copy() {
        try {
            await navigator.clipboard.writeText(link.guest);
            setNotice('Link copied.');
        } catch {
            linkField.current?.focus();
            linkField.current?.select();
            setNotice('Link selected. Copy it with your device’s copy command.');
        }
    }

    async function share() {
        try {
            await navigator.share({ title: 'Join my call', url: link.guest });
        } catch (error) {
            if (error.name !== 'AbortError') setNotice('Use Copy link to share it manually.');
        }
    }

    return <div className="space-y-3 rounded-xl border border-white/10 bg-white/5 p-4 text-white">
        <form onSubmit={create} className="flex flex-wrap items-end gap-2">
            <label className="grid flex-1 gap-1 text-sm">Call type
                <select value={kind} onChange={event => setKind(event.target.value)} className="rounded-lg bg-slate-800 px-3 py-2">
                    <option value="video">Video</option><option value="voice">Audio</option>
                </select>
            </label>
            <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 font-semibold disabled:opacity-50">
                <LinkIcon className="h-5 w-5" aria-hidden="true" /> {busy ? 'Creating…' : 'Create link'}
            </button>
        </form>
        {link && <>
            <input ref={linkField} readOnly value={link.guest} aria-label="Guest call link" onFocus={event => event.target.select()}
                className="w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm" />
            <p className="text-xs text-gray-300">Guests can request to join without an account. Link expires at {new Date(link.expires * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>
            <div className="flex flex-wrap gap-2">
                <button type="button" onClick={copy} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-sm"><ClipboardDocumentIcon className="h-5 w-5" aria-hidden="true" /> Copy link</button>
                {navigator.share && <button type="button" onClick={share} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-sm"><ShareIcon className="h-5 w-5" aria-hidden="true" /> Share link</button>}
                {onSend && <button type="button" disabled={busy} onClick={sendToChat} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-sm disabled:opacity-50"><PaperAirplaneIcon className="h-5 w-5" aria-hidden="true" /> Send to chat</button>}
                <a href={link.host} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold"><PhoneIcon className="h-5 w-5" aria-hidden="true" /> Open as host</a>
            </div>
        </>}
        {notice && <p role="status" className="text-sm text-gray-200">{notice}</p>}
    </div>;
}
