import { useEffect, useState } from 'react';
import { API_BASE_URL } from '../../utils/apiBaseUrl';
import { applyCallQuality, updateCallQuality } from './mediaPolicy';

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

    useEffect(() => {
        if (!session) return undefined;
        const { seat, media } = session;
        const abort = new AbortController();
        const peers = new Map();
        const streams = new Map();
        let timer;
        let after = 0;
        let ice;
        let rounds = 0;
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
            const node = { pc, queued: [], restarts: 0, retryAt: Date.now() + 12000, quality: { level: 0, goodSamples: 0 } };
            peers.set(target, node);
            for (const track of media.getTracks()) pc.addTrack(track, media);
            if (seat.kind === 'video' && !media.getVideoTracks().length) pc.addTransceiver('video', { direction: 'recvonly' });
            pc.onicecandidate = ({ candidate }) => {
                if (candidate) send(target, 'candidate', candidate.toJSON()).catch(reportError);
            };
            pc.ontrack = event => {
                if (abort.signal.aborted) return;
                const stream = event.streams[0] || streams.get(target) || new MediaStream();
                if (!event.streams[0]) stream.addTrack(event.track);
                streams.set(target, stream);
                setState(current => ({ ...current, streams: Object.fromEntries(streams) }));
            };
            pc.onconnectionstatechange = () => {
                if (pc.connectionState === 'connected') {
                    node.restarts = 0;
                    node.retryAt = Infinity;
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

        async function poll() {
            try {
                const result = await guestCallRequest(roomId, `state?after=${after}&ice=${ice ? 0 : 1}`, { seat, signal: abort.signal });
                if (abort.signal.aborted) return;
                if (result.status === 'admitted' && !ice) {
                    ice = result.iceServers;
                    relayAvailable = ice.some(server => [server.urls].flat().some(url => /^turns?:/i.test(url)));
                }
                const targets = new Set(result.participants.filter(person => person.id !== seat.id).map(person => person.id));
                for (const [target, node] of peers) {
                    if (targets.has(target)) continue;
                    node.pc.close();
                    peers.delete(target);
                    streams.delete(target);
                }

                for (const target of targets) {
                    if (peers.has(target)) continue;
                    const node = connect(target);
                    if (seat.id < target) await offer(node, target).catch(reportError);
                }
                for (const signal of result.signals) {
                    after = signal.id;
                    const node = peers.get(signal.fromId);
                    if (node) await receive(node, signal).catch(reportError);
                }
                for (const [target, node] of peers) {
                    const { pc } = node;
                    if (seat.id >= target || node.offering || pc.connectionState === 'connected' ||
                        node.restarts >= 2 || Date.now() < node.retryAt) continue;
                    node.restarts += 1;
                    node.retryAt = Date.now() + 12000;
                    try {
                        if (pc.signalingState === 'have-local-offer') {
                            await pc.setLocalDescription({ type: 'rollback' });
                        }
                        if (pc.signalingState === 'stable') await offer(node, target, true);
                    } catch {
                        reportError();
                    }
                }
                const disconnected = [...peers.values()].some(({ pc, restarts }) =>
                    pc.connectionState === 'failed' || (restarts >= 2 && pc.connectionState !== 'connected'));
                const connecting = [...peers.values()].some(({ pc }) => pc.connectionState !== 'connected');
                let notice = connecting ? 'Connecting audio and video…' : '';
                if (disconnected) notice = relayAvailable ? 'Media connection interrupted. Reconnecting where possible.'
                    : 'Media could not connect. This network may require a call relay.';
                setState(previous => ({ ...previous, ...result, streams: Object.fromEntries(streams), notice }));
                if (++rounds % 3 === 0) {
                    await Promise.allSettled([...peers.values()].map(async node => {
                        if (node.pc.connectionState !== 'connected') return;
                        const stats = await node.pc.getStats();
                        node.quality = updateCallQuality(node.quality, stats, peers.size);
                        await applyCallQuality(node.pc, node.quality.level);
                    }));
                }
            } catch (error) {
                if (abort.signal.aborted) return;
                if ([403, 404, 410].includes(error.status)) {
                    onClosed(error.message);
                    return;
                }
                setState(current => ({ ...current, notice: 'Reconnecting…' }));
            }
            if (!abort.signal.aborted) timer = setTimeout(poll, 1200);
        }

        const leave = () => {
            guestCallRequest(roomId, 'action', { seat, data: { action: 'leave' }, keepalive: true }).catch(() => {});
        };
        window.addEventListener('pagehide', leave);
        poll();
        return () => {
            abort.abort();
            clearTimeout(timer);
            window.removeEventListener('pagehide', leave);
            for (const node of peers.values()) node.pc.close();
        };
    }, [roomId, session, onClosed]);

    return state;
}
