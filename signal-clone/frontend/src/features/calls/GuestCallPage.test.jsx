// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import GuestCallPage from './GuestCallPage';
import { guestCallRequest } from './useGuestCall';

vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../utils/clientRouter', () => ({ useParams: () => ({ roomId: 'a'.repeat(32) }) }));
const call = vi.hoisted(() => ({ participants: [], waiting: [], streams: {}, status: 'waiting' }));
vi.mock('./useGuestCall', () => ({
    guestCallRequest: vi.fn(),
    useGuestCall: () => call,
}));

afterEach(() => vi.unstubAllGlobals());

it.each([
    { owner: false, others: 0, layout: 'solo' },
    { owner: true, others: 1, layout: 'pair' },
    { owner: true, others: 5, layout: 'group' },
])('opens a shared call in the $layout layout (owner: $owner)', async ({ owner, others, layout }) => {
    call.participants = Array.from({ length: others }, (_, index) => ({ id: `guest-${index}`, name: `Guest ${index}` }));
    call.waiting = owner ? [{ id: 'waiting-1', name: 'Visitor' }] : [];
    axios.post.mockReset().mockResolvedValueOnce({ data: { host: owner, kind: 'voice' } });
    axios.get.mockReset().mockResolvedValueOnce({ data: { csrfToken: 'fresh-csrf' } });
    guestCallRequest.mockReset();
    if (owner) axios.post.mockResolvedValueOnce({ data: { id: 'host-seat', secret: 'secret', host: true, kind: 'voice' } });
    const prior = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const oldUrl = location.href;
    history.replaceState(null, '', `/call-link/${'a'.repeat(32)}#${'b'.repeat(43)}`);
    const element = document.createElement('div');
    document.body.appendChild(element);
    const root = createRoot(element);
    const stop = vi.fn();
    const track = { enabled: true, stop };
    vi.stubGlobal('RTCPeerConnection', function RTCPeerConnection() {});
    const media = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
    const getUserMedia = vi.fn().mockResolvedValue(media);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    guestCallRequest.mockResolvedValueOnce({ id: 'seat', secret: 'secret', kind: 'voice' });
    try {
        await act(async () => root.render(<GuestCallPage />));
        const input = element.querySelector('input');
        if (owner) expect(input).toBeNull();
        else await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'Visitor');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => element.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
        if (owner) {
            expect(axios.post).toHaveBeenLastCalledWith(`/api/call-links/${'a'.repeat(32)}/host`, {}, { headers: { 'X-CSRF-Token': 'fresh-csrf' } });
            expect(guestCallRequest).not.toHaveBeenCalled();
        } else {
            expect(guestCallRequest).toHaveBeenCalledWith('a'.repeat(32), 'join', { data: { name: 'Visitor', invite: 'b'.repeat(43) } });
            expect(element.textContent).toContain('Waiting for the host');
        }
        expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ video: false }));
        const grid = element.querySelector('[aria-label="Call participants"]');
        expect(grid.classList.contains(`guest-call-${layout}`)).toBe(true);
        expect(grid.querySelectorAll('article')).toHaveLength(others + 1);
        if (owner) {
            expect(element.querySelector('[aria-label="Remove Guest 0"] svg')).not.toBeNull();
            expect(element.querySelector('[aria-label="Admit Visitor"] svg')).not.toBeNull();
            expect(element.querySelector('[aria-label="Decline Visitor"] svg')).not.toBeNull();
        }
    } finally {
        await act(async () => root.unmount());
        expect(stop).toHaveBeenCalled();
        delete navigator.mediaDevices;
        element.remove();
        history.replaceState(null, '', oldUrl);
        globalThis.IS_REACT_ACT_ENVIRONMENT = prior;
    }
});
