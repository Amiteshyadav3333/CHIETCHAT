import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useParams } from '../../utils/clientRouter';
import { callMediaConstraints } from './mediaPolicy';
import { guestCallRequest, useGuestCall } from './useGuestCall';

function Participant({ name, stream, local, video }) {
    const element = useRef(null);
    const [needsPlay, setNeedsPlay] = useState(false);
    useEffect(() => {
        const player = element.current;
        if (!player || !stream) return undefined;
        let attached = true;
        player.srcObject = stream;
        player.play().catch(() => { if (attached) setNeedsPlay(true); });
        return () => { attached = false; player.srcObject = null; };
    }, [stream, video]);
    return <article className="relative grid min-h-32 place-items-center overflow-hidden rounded-2xl bg-slate-900">
        {video ? <video ref={element} autoPlay playsInline muted={local} className="h-full max-h-80 w-full object-cover" />
            : !local && <audio ref={element} autoPlay />}
        <span className={video ? 'absolute bottom-2 left-2 rounded-lg bg-black/70 px-2 py-1 text-sm' : 'p-6 font-semibold'}>{name}</span>
        {needsPlay && <button className="absolute right-2 top-2 rounded-lg bg-slate-800 px-2 py-1" onClick={() =>
            element.current?.play().then(() => setNeedsPlay(false)).catch(() => {})}>Play audio</button>}
    </article>;
}

export default function GuestCallPage() {
    const { roomId } = useParams();
    const [invite] = useState(() => window.location.hash.slice(1));
    const privateHostLink = invite === 'host';
    const publicInvite = /^[\w-]{43}$/.test(invite);
    const valid = /^[a-f0-9]{32}$/.test(roomId || '') && (privateHostLink || publicInvite);
    const [room, setRoom] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const host = room?.host ?? privateHostLink;
    const [session, setSession] = useState(null);
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [muted, setMuted] = useState(false);
    const [camera, setCamera] = useState(true);
    const current = useRef(null);
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            current.current?.media.getTracks().forEach(track => track.stop());
        };
    }, []);

    useEffect(() => {
        if (!valid) return undefined;
        const controller = new AbortController();
        axios.post(`/api/call-links/${roomId}/preview`, { invite }, { signal: controller.signal })
            .then(({ data }) => { if (!controller.signal.aborted) setRoom(data); })
            .catch(error => {
                if (!controller.signal.aborted) setError(error.response?.data?.error || 'Could not open this call link.');
            });
        return () => controller.abort();
    }, [roomId, invite, valid, attempt]);

    const finish = useCallback(message => {
        current.current?.media.getTracks().forEach(track => track.stop());
        current.current = null;
        setSession(null);
        setError(message);
    }, []);
    const state = useGuestCall(roomId, session, finish);

    async function join(event) {
        event.preventDefault();
        setBusy(true);
        setError('');
        let seat;
        let media;
        try {
            if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
                throw new Error('Your browser does not support calls.');
            }
            try {
                media = await navigator.mediaDevices.getUserMedia(callMediaConstraints(room.kind));
            } catch (error) {
                if (room.kind !== 'video' || !['NotFoundError', 'NotReadableError', 'OverconstrainedError'].includes(error.name)) throw error;
                media = await navigator.mediaDevices.getUserMedia(callMediaConstraints('voice'));
            }
            if (!mounted.current) throw new Error('Call closed.');
            if (host) {
                const { data: csrf } = await axios.get('/api/auth/csrf');
                seat = (await axios.post(`/api/call-links/${roomId}/host`, {}, {
                    headers: { 'X-CSRF-Token': csrf.csrfToken },
                })).data;
            } else {
                seat = await guestCallRequest(roomId, 'join', { data: { name, invite } });
            }
            if (!mounted.current) throw new Error('Call closed.');
            const next = { seat, media };
            current.current = next;
            setSession(next);
            setMuted(false);
            setCamera(Boolean(media.getVideoTracks().length));
        } catch (error) {
            media?.getTracks().forEach(track => track.stop());
            if (seat) guestCallRequest(roomId, 'action', { seat, data: { action: 'leave' } }).catch(() => {});
            if (mounted.current) setError(error.name === 'NotAllowedError' ? 'Allow microphone or camera access and try again.'
                : error.response?.data?.error || error.message || 'Could not join this call.');
        } finally {
            if (mounted.current) setBusy(false);
        }
    }

    async function action(type, target) {
        try {
            await guestCallRequest(roomId, 'action', { seat: session.seat, data: { action: type, target } });
            if (type === 'end' || type === 'leave') finish(type === 'end' ? 'Call ended.' : 'You left the call.');
        } catch (error) {
            if (['leave', 'end'].includes(type)) finish(error.message);
            else setError(error.message);
        }
    }

    return <main className="min-h-dvh bg-[#0c1622] px-4 py-8 text-white">
        <div className="mx-auto max-w-4xl space-y-5">
            <h1 className="text-3xl font-bold">{session?.seat.kind === 'voice' ? 'Audio call' : session?.seat.kind === 'video' ? 'Video call' : 'Join call'}</h1>
            {(error || (session && state.notice)) && <p role="status" className="rounded-lg bg-slate-800 p-3">{error || state.notice}</p>}
            {!valid ? <p role="alert">This call link is incomplete or invalid.</p> : !room ?
                (error ? <button type="button" onClick={() => { setError(''); setAttempt(value => value + 1); }}>Try again</button>
                    : <p role="status">Opening call link…</p>) : !session ?
                <form onSubmit={join} className="grid max-w-md gap-4 rounded-2xl border border-white/10 bg-slate-900 p-5">
                    {!host && <label className="grid gap-2">Display name<input autoComplete="off" required maxLength={60} value={name}
                        onChange={event => setName(event.target.value)} className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2" /></label>}
                    <p className="text-sm text-slate-300">{host ? 'Admit guests after they request to join.' : 'The host must admit you. You can join without an account.'}</p>
                    <button type="submit" disabled={busy} className="rounded-lg bg-emerald-600 px-4 py-3 font-semibold disabled:opacity-50">
                        {busy ? 'Joining…' : host ? 'Start as host' : 'Request to join'}
                    </button>
                </form> : <>
                    {!host && state.status === 'waiting' && <p role="status">Waiting for the host to admit you…</p>}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
                        <Participant name="You" local video={session.seat.kind === 'video' && camera} stream={session.media} />
                        {state.participants.filter(person => person.id !== session.seat.id).map(person => <div key={person.id}>
                            <Participant name={person.name} stream={state.streams[person.id]} video={session.seat.kind === 'video'} />
                            {host && <button className="mt-1 text-sm text-slate-300" onClick={() => action('remove', person.id)}>Remove {person.name}</button>}
                        </div>)}
                    </div>
                    {!!state.waiting.length && host && <section className="rounded-xl bg-slate-900 p-4">
                        <h2 className="font-bold">Waiting to join</h2>
                        {state.waiting.map(person => <div key={person.id} className="mt-2 flex flex-wrap items-center gap-2">
                            <span className="min-w-0 grow break-all">{person.name}</span>
                            <button className="rounded-lg bg-emerald-600 px-3 py-2" onClick={() => action('admit', person.id)}>Admit</button>
                            <button className="rounded-lg bg-white/10 px-3 py-2" onClick={() => action('remove', person.id)}>Decline</button>
                        </div>)}
                    </section>}
                    <nav aria-label="Call controls" className="flex flex-wrap gap-2">
                        <button className="rounded-lg bg-white/10 px-3 py-2" onClick={() => {
                            session.media.getAudioTracks().forEach(track => { track.enabled = muted; }); setMuted(!muted);
                        }}>{muted ? 'Unmute' : 'Mute'}</button>
                        {session.media.getVideoTracks().length > 0 && <button className="rounded-lg bg-white/10 px-3 py-2" onClick={() => {
                            session.media.getVideoTracks().forEach(track => { track.enabled = !camera; }); setCamera(!camera);
                        }}>{camera ? 'Turn camera off' : 'Turn camera on'}</button>}
                        <button className="rounded-lg bg-rose-700 px-3 py-2" onClick={() => action(host ? 'end' : 'leave')}>
                            {host ? 'End call for everyone' : 'Leave call'}
                        </button>
                    </nav>
                </>}
        </div>
    </main>;
}
