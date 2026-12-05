// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useGuestCall } from './useGuestCall';

it('queues an early ICE candidate and attaches remote media after admission', async () => {
    const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const root = createRoot(document.createElement('div'));
    const send = vi.fn();
    const remote = {};
    let pc;
    class Peer {
        constructor() { pc = this; }
        addTrack = vi.fn();
        addIceCandidate = vi.fn().mockResolvedValue(undefined);
        close = vi.fn();
        async setRemoteDescription(value) { this.remoteDescription = value; }
        async createAnswer() { return { type: 'answer', sdp: 'answer' }; }
        async setLocalDescription(value) { this.localDescription = { toJSON: () => value }; }
    }
    vi.stubGlobal('RTCPeerConnection', Peer);
    const participant = { id: 'a', name: 'Host' };
    const candidate = { candidate: 'candidate:test', sdpMid: '0' };
    const reply = {
        status: 'admitted', waiting: [], participants: [participant], iceServers: [{ urls: ['stun:test.example'] }],
        signals: [
            { id: 1, fromId: 'a', type: 'candidate', value: candidate },
            { id: 2, fromId: 'a', type: 'description', value: { type: 'offer', sdp: 'offer' } },
        ],
    };
    vi.stubGlobal('fetch', async (url, options) => {
        if (url.includes('/state?')) return { ok: true, json: async () => reply };
        send(JSON.parse(options.body));
        return { ok: true, json: async () => ({ ok: true }) };
    });
    const media = { getTracks: () => [{ kind: 'audio' }, { kind: 'video' }], getVideoTracks: () => [{}] };
    const session = { media, seat: { id: 'b', secret: 'seat-test', kind: 'video' } };
    const onClosed = vi.fn();
    let state;
    function Harness() {
        state = useGuestCall('room', session, onClosed);
        return null;
    }
    try {
        await act(async () => root.render(<Harness />));
        expect(pc.addTrack).toHaveBeenCalledTimes(2);
        expect(pc.addIceCandidate).toHaveBeenCalledWith(candidate);
        await act(async () => vi.waitFor(() => expect(send).toHaveBeenCalledWith({ action: "signal", target: "a", type: "description", value: { type: "answer", sdp: "answer" } })));
        await act(async () => pc.ontrack({ streams: [remote] }));
        expect(state.streams.a).toBe(remote);
    } finally {
        await act(async () => root.unmount());
        expect(pc?.close).toHaveBeenCalled();
        vi.unstubAllGlobals();
        globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
    }
});

it('shows the roster and connects other guests while one peer offer is stalled', async () => {
    const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const root = createRoot(document.createElement('div'));
    const peers = [];
    const sent = vi.fn();
    class Peer {
        constructor() { peers.push(this); }
        addTrack = vi.fn();
        close = vi.fn();
        createOffer() {
            if (this === peers[0]) return new Promise(() => {});
            return Promise.resolve({ type: 'offer', sdp: 'second-offer' });
        }
        async setLocalDescription(value) { this.localDescription = { toJSON: () => value }; }
    }
    vi.stubGlobal('RTCPeerConnection', Peer);
    const participants = [{ id: 'b', name: 'First guest' }, { id: 'c', name: 'Second guest' }];
    const fetchState = vi.fn().mockResolvedValue({ status: 'admitted', waiting: [], participants, signals: [], iceServers: [] });
    vi.stubGlobal('fetch', async (url, options) => {
        if (url.includes('/state?')) return { ok: true, json: fetchState };
        sent(JSON.parse(options.body));
        return { ok: true, json: async () => ({ ok: true }) };
    });
    const media = { getTracks: () => [{ kind: 'video' }], getVideoTracks: () => [{}] };
    const session = { media, seat: { id: 'a', secret: 'seat-test', kind: 'video' } };
    const onClosed = vi.fn();
    let state;
    function Harness() {
        state = useGuestCall('room', session, onClosed);
        return null;
    }
    try {
        await act(async () => root.render(<Harness />));
        expect(state.participants).toEqual(participants);
        expect(peers).toHaveLength(2);
        expect(sent).toHaveBeenCalledWith(expect.objectContaining({ target: 'c', type: 'description' }));
        const reads = fetchState.mock.calls.length;
        await act(async () => state.refresh());
        expect(fetchState).toHaveBeenCalledTimes(reads + 1);
    } finally {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
        globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
    }
});
