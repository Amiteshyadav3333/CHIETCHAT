import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../../utils/apiBaseUrl';
import { applyCallQuality, guestVideoProfiles, initialGuestQuality, updateCallQuality } from './mediaPolicy';

export async function guestCallRequest(room, path, { seat, data, signal, keepalive } = {}) {
    const response = await fetch(`${API_BASE_URL}/api/call-links/${room}/${path}`, {
        method: data ? 'POST' : 'GET',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { ...(data ? { 'Content-Type': 'application/json' } : {}), ...(seat ? { 'X-Call-Seat': `${seat.id}.${seat.secret}` } : {}) },
        body: data ? JSON.stringify(data) : undefined,
        signal,
        keepalive,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(payload.error || 'The call service did not respond.'), { status: response.status });
    return payload;
}

export function useGuestCall(roomId, session, onClosed) {
    const [state, setState] = useState({ participants: [], waiting: [], streams: {}, status: 'waiting', notice: '' });

    const refreshRef = useRef(null);
    const refresh = useCallback(() => refreshRef.current?.(), []);

    useEffect(() => {
        if (!session) return undefined;
        const { seat, media } = session;
        const abort = new AbortController();
        const peers = new Map();
        const streams = new Map();
        let timer;
        let after = 0;
        let ice;
        let polling = false;
        let refreshQueued = false;
        let fastUntil = Date.now() + 12000;
        let qualityTimer;
        const network = navigator.connection;
        let relayAvailable = false;

        const send = (target, type, value) => guestCallRequest(roomId, 'action', {
            seat, data: { action: 'signal', target, type, value }, signal: abort.signal,
        });
        const reportError = () => {
            if (!abort.signal.aborted) setState(current => ({ ...current, notice: 'Some participants could not connect.' }));
        };

        async function offer(node, target, iceRestart = false) {
            if (node.offering) return;
            node.offering = true;
            try {
                const description = await node.pc.createOffer({ iceRestart });
                await node.pc.setLocalDescription(description);
                await send(target, 'description', node.pc.localDescription.toJSON());
            } finally {
                node.offering = false;
            }
        }

        function connect(target) {
            const pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: 'max-bundle' });
            const node = {
                pc, queued: [], restarts: 0, retryAt: Date.now() + 12000,
                quality: initialGuestQuality(network), pending: Promise.resolve(), measuring: false,
            };
            peers.set(target, node);
            for (const track of media.getTracks()) pc.addTrack(track, media);
            if (seat.kind === 'video' && !media.getVideoTracks().length) pc.addTransceiver('video', { direction: 'recvonly' });
            pc.onicecandidate = ({ candidate }) => {
                if (candidate) send(target, 'candidate', candidate.toJSON()).catch(reportError);
            };
            pc.ontrack = event => {
                if (abort.signal.aborted || peers.get(target) !== node) return;
                const stream = event.streams[0] || streams.get(target) || new MediaStream();
                if (!event.streams[0]) stream.addTrack(event.track);
                streams.set(target, stream);
                setState(current => ({ ...current, streams: Object.fromEntries(streams) }));
            };
            pc.onconnectionstatechange = () => {
                if (pc.connectionState === 'connected') {
                    node.restarts = 0;
                    node.retryAt = Infinity;
                    measureQuality(node, false).catch(() => {});
                } else if (['failed', 'disconnected'].includes(pc.connectionState)) {
                    node.retryAt = Date.now() + (pc.connectionState === 'failed' ? 0 : 3000);
                }
            };
            return node;
        }

        async function receive(node, signal) {
            const { pc } = node;
            if (signal.type === 'candidate') {
                if (pc.remoteDescription) await pc.addIceCandidate(signal.value);
                else node.queued.push(signal.value);
                return;
            }
            await pc.setRemoteDescription(signal.value);
            for (const candidate of node.queued.splice(0)) {
                await pc.addIceCandidate(candidate).catch(reportError);
            }
            if (signal.value.type === 'offer') {
                await pc.setLocalDescription(await pc.createAnswer());
                await send(signal.fromId, 'description', pc.localDescription.toJSON());
            }
        }

        function enqueue(node, work) {
            node.pending = node.pending.then(() => {
                if (!abort.signal.aborted && node.pc.signalingState !== 'closed') return work();
            }).catch(reportError);
        }

        async function measureQuality(node, sample = true) {
            if (node.measuring || node.pc.connectionState !== 'connected' || abort.signal.aborted) return;
            node.measuring = true;
            try {
                if (sample) {
                    const stats = await node.pc.getStats();
                    node.quality = updateCallQuality(node.quality, stats, peers.size, guestVideoProfiles);
                }
                if (!abort.signal.aborted && node.pc.connectionState === 'connected') {
                    const minimum = peers.size >= 4 ? 2 : peers.size > 1 ? 1 : 0;
                    await applyCallQuality(node.pc, Math.max(node.quality.level, minimum), null, guestVideoProfiles);
                }
            } finally {
                node.measuring = false;
            }
        }

        function requestRefresh() {
            if (abort.signal.aborted) return;
            fastUntil = Date.now() + 12000;
            clearTimeout(timer);
            if (polling) refreshQueued = true;
            else poll();
        }

        async function poll() {
            polling = true;
            let delay = 1200;
            try {
                const result = await guestCallRequest(roomId, `state?after=${after}&ice=${ice ? 0 : 1}`, { seat, signal: abort.signal });
                if (abort.signal.aborted) return;
                if (result.status === 'admitted' && !ice) {
                    ice = result.iceServers || [];
                    relayAvailable = ice.some(server => [server.urls].flat().some(url => /^turns?:/i.test(url)));
                }
                const targets = new Set(result.participants.filter(person => person.id !== seat.id).map(person => person.id));
                for (const [target, node] of peers) {
                    if (targets.has(target)) continue;
                    node.pc.close();
                    peers.delete(target);
                    streams.delete(target);
                }

                const previousPeerCount = peers.size;
                const newTargets = [...targets].filter(target => !peers.has(target));
                if (newTargets.length) fastUntil = Date.now() + 12000;
                const connecting = newTargets.length || [...peers.values()].some(({ pc }) => pc.connectionState !== 'connected');
                const disconnected = [...peers.values()].some(({ pc, restarts }) =>
                    pc.connectionState === 'failed' || (restarts >= 2 && pc.connectionState !== 'connected'));
                let notice = connecting ? 'Connecting audio and video…' : '';
                if (disconnected) notice = relayAvailable ? 'Media connection interrupted. Reconnecting where possible.'
                    : 'Media could not connect. This network may require a call relay.';
                // Show admitted participants before any offer or answer finishes.
                setState(previous => ({ ...previous, status: result.status, participants: result.participants,
                    waiting: result.waiting, streams: Object.fromEntries(streams), notice }));

                for (const target of newTargets) {
                    try {
                        const node = connect(target);
                        if (seat.id < target) enqueue(node, () => offer(node, target));
                    } catch {
                        reportError();
                    }
                }
                if (previousPeerCount !== peers.size) {
                    for (const node of peers.values()) measureQuality(node, false).catch(() => {});
                }
                for (const signal of result.signals) {
                    after = signal.id;
                    const node = peers.get(signal.fromId);
                    if (node) enqueue(node, () => receive(node, signal));
                }
                for (const [target, node] of peers) {
                    const { pc } = node;
                    if (seat.id >= target || node.offering || pc.connectionState === 'connected' ||
                        node.restarts >= 2 || Date.now() < node.retryAt) continue;
                    node.retryAt = Date.now() + 12000;
                    enqueue(node, async () => {
                        if (pc.connectionState === 'connected') return;
                        node.restarts += 1;
                        if (pc.signalingState === 'have-local-offer') {
                            await pc.setLocalDescription({ type: 'rollback' });
                        }
                        if (pc.signalingState === 'stable') await offer(node, target, true);
                    });
                }
                delay = Date.now() < fastUntil ? 400 : result.status === 'waiting' ? 850 : 1000;
            } catch (error) {
                if (abort.signal.aborted) return;
                if ([403, 404, 410].includes(error.status)) {
                    onClosed(error.message);
                    return;
                }
                delay = 1600;
                setState(current => ({ ...current, notice: 'Reconnecting…' }));
            } finally {
                polling = false;
            }
            if (!abort.signal.aborted) {
                timer = setTimeout(poll, refreshQueued ? 0 : delay);
                refreshQueued = false;
            }
        }

        const leave = () => {
            guestCallRequest(roomId, 'action', { seat, data: { action: 'leave' }, keepalive: true }).catch(() => {});
        };
        window.addEventListener('pagehide', leave);
        refreshRef.current = requestRefresh;
        if (seat.kind === 'video') {
            qualityTimer = setInterval(() => {
                for (const node of peers.values()) measureQuality(node).catch(() => {});
            }, 2000);
        }
        poll();
        return () => {
            refreshRef.current = null;
            clearInterval(qualityTimer);
            abort.abort();
            clearTimeout(timer);
            window.removeEventListener('pagehide', leave);
            for (const node of peers.values()) node.pc.close();
        };
    }, [roomId, session, onClosed]);

    return { ...state, refresh };
}
