import { MicrophoneIcon, PhoneXMarkIcon, VideoCameraIcon, VideoCameraSlashIcon, SignalIcon, ArrowPathIcon, ArrowRightEndOnRectangleIcon, CheckIcon, XMarkIcon, UserMinusIcon, SpeakerWaveIcon } from '@heroicons/react/24/outline';
import './guestCall.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useParams } from '../../utils/clientRouter';
import { guestCallMediaConstraints } from './mediaPolicy';
import { guestCallRequest, useGuestCall } from './useGuestCall';

function Participant({ name, stream, local, video, cameraOff = false }) {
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
    return <article className="guest-call-tile">
        {video ? <video ref={element} autoPlay playsInline muted={local} className="guest-call-video" style={cameraOff ? { visibility: 'hidden' } : undefined} />
            : !local && <audio ref={element} autoPlay />}
        {(!video || !stream || cameraOff) && <div className="guest-call-avatar" aria-hidden="true">{name.trim().slice(0, 1).toUpperCase()}</div>}
        <span className="guest-call-name">{name}</span>
        {needsPlay && <button type="button" className="guest-call-play-audio guest-call-icon-button"
            aria-label={`Play audio for ${name}`} title={`Play audio for ${name}`} onClick={() =>
                element.current?.play().then(() => setNeedsPlay(false)).catch(() => {})}>
            <SpeakerWaveIcon aria-hidden="true" />
        </button>}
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
                media = await navigator.mediaDevices.getUserMedia(guestCallMediaConstraints(room.kind));
            } catch (error) {
                if (room.kind !== 'video' || !['NotFoundError', 'NotReadableError', 'OverconstrainedError'].includes(error.name)) throw error;
                media = await navigator.mediaDevices.getUserMedia(guestCallMediaConstraints('voice'));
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
            if (type === 'admit' || type === 'remove') state.refresh?.();
            if (type === 'end' || type === 'leave') finish(type === 'end' ? 'Call ended.' : 'You left the call.');
        } catch (error) {
            if (['leave', 'end'].includes(type)) finish(error.message);
            else setError(error.message);
        }
    }

    const videoCall = (session?.seat.kind ?? room?.kind) === 'video';
    const participants = session ? state.participants.filter(person => person.id !== session.seat.id) : [];
    const waiting = session && !host && state.status === 'waiting';
    const participantCount = participants.length + 1;
    const gridLayout = participantCount === 1 ? 'solo' : participantCount === 2 ? 'pair' : 'group';
    const layout = !session ? 'guest-call-entry' : videoCall ? 'guest-call-video-room' : 'guest-call-audio-room';
    return <main className={`guest-call-page ${layout}`}>
        <div className="guest-call-layout">
            <header className="guest-call-header">
                <div className="guest-call-brand"><img src="/ducor-lion-mark.svg" alt="" /> Ducor</div>
                <h1>{room ? (videoCall ? 'Video call' : 'Audio call') : 'Join call'}</h1>
                {session && !waiting && <span className="guest-call-count">{participantCount} in call</span>}
            </header>
            {(error || (session && state.notice)) && <p role="status" className="guest-call-status">{error || state.notice}</p>}
            {!valid ? <p role="alert">This call link is incomplete or invalid.</p> : !room ?
                (error ? <button type="button" className="guest-call-primary" onClick={() => { setError(''); setAttempt(value => value + 1); }}>
                    <ArrowPathIcon aria-hidden="true" /> Try again
                </button>
                    : <p role="status">Opening call link…</p>) : !session ?
                <form onSubmit={join} className="guest-call-join">
                    <div className="guest-call-entry-icon">{videoCall ? <VideoCameraIcon aria-hidden="true" /> : <MicrophoneIcon aria-hidden="true" />}</div>
                    <h2>{host ? 'Start your call' : 'Join this call'}</h2>
                    {!host && <label className="grid gap-2">Display name<input autoComplete="off" required maxLength={60} value={name}
                        onChange={event => setName(event.target.value)} className="guest-call-input" /></label>}
                    <p className="text-sm text-slate-300">{host ? 'Admit guests after they request to join.' : 'The host must admit you. You can join without an account.'}</p>
                    <button type="submit" disabled={busy} className="guest-call-primary">
                        <ArrowRightEndOnRectangleIcon aria-hidden="true" />
                        {busy ? 'Joining…' : host ? 'Start as host' : 'Request to join'}
                    </button>
                </form> : <>
                    {waiting && <p role="status" className="guest-call-status"><SignalIcon aria-hidden="true" /> Waiting for the host to admit you…</p>}
                    <section aria-label="Call participants" className={`guest-call-grid guest-call-${gridLayout}`}
                        data-density={participantCount > 4 ? 'compact' : 'regular'}>
                        <div className="guest-call-self">
                            <Participant name="You" local video={videoCall} cameraOff={!camera} stream={session.media} />
                        </div>
                        {participants.map(person => <div className="guest-call-person" key={person.id}>
                            <Participant name={person.name} stream={state.streams[person.id]} video={videoCall} />
                            {host && <button type="button" className="guest-call-remove guest-call-icon-button"
                                aria-label={`Remove ${person.name}`} title={`Remove ${person.name}`} onClick={() => action('remove', person.id)}>
                                <UserMinusIcon aria-hidden="true" />
                            </button>}
                        </div>)}
                    </section>
                    {!!state.waiting.length && host && <section className="guest-call-lobby">
                        <h2 className="font-bold">Waiting to join</h2>
                        {state.waiting.map(person => <div key={person.id} className="guest-call-lobby-row">
                            <span className="guest-call-request-name">{person.name}</span>
                            <button type="button" className="guest-call-admit guest-call-icon-button"
                                aria-label={`Admit ${person.name}`} title={`Admit ${person.name}`} onClick={() => action('admit', person.id)}>
                                <CheckIcon aria-hidden="true" />
                            </button>
                            <button type="button" className="guest-call-decline guest-call-icon-button"
                                aria-label={`Decline ${person.name}`} title={`Decline ${person.name}`} onClick={() => action('remove', person.id)}>
                                <XMarkIcon aria-hidden="true" />
                            </button>
                        </div>)}
                    </section>}
                    <nav aria-label="Call controls" className="guest-call-controls">
                        <button type="button" aria-pressed={muted} onClick={() => {
                            session.media.getAudioTracks().forEach(track => { track.enabled = muted; }); setMuted(!muted);
                        }}><span className={muted ? 'guest-call-control-icon guest-call-mic-off' : 'guest-call-control-icon'}><MicrophoneIcon aria-hidden="true" /></span>{muted ? 'Unmute' : 'Mute'}</button>
                        {session.media.getVideoTracks().length > 0 && <button type="button" aria-pressed={!camera} onClick={() => {
                            session.media.getVideoTracks().forEach(track => { track.enabled = !camera; }); setCamera(!camera);
                        }}><span className="guest-call-control-icon">{camera ? <VideoCameraIcon aria-hidden="true" /> : <VideoCameraSlashIcon aria-hidden="true" />}</span>{camera ? 'Camera off' : 'Camera on'}</button>}
                        <button type="button" className="guest-call-end" onClick={() => action(host ? 'end' : 'leave')}>
                            <span className="guest-call-control-icon"><PhoneXMarkIcon aria-hidden="true" /></span>{host ? 'End call' : 'Leave'}
                        </button>
                    </nav>
                </>}
        </div>
    </main>;
}
