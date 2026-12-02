// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import GuestCallPage from './GuestCallPage';
import { guestCallRequest } from './useGuestCall';

vi.mock('../../utils/clientRouter', () => ({ useParams: () => ({ roomId: 'a'.repeat(32) }) }));
vi.mock('./useGuestCall', () => ({
    guestCallRequest: vi.fn(),
    useGuestCall: () => ({ participants: [], waiting: [], streams: {}, status: 'waiting' }),
}));

afterEach(() => vi.unstubAllGlobals());

it('enrolls an unsigned visitor and shows the waiting room for an audio invite', async () => {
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
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'Visitor');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => element.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
        expect(guestCallRequest).toHaveBeenCalledWith('a'.repeat(32), 'join', { data: { name: 'Visitor', invite: 'b'.repeat(43) } });
        expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ video: false }));
        expect(element.textContent).toContain('Waiting for the host');
    } finally {
        await act(async () => root.unmount());
        expect(stop).toHaveBeenCalled();
        delete navigator.mediaDevices;
        element.remove();
        history.replaceState(null, '', oldUrl);
        globalThis.IS_REACT_ACT_ENVIRONMENT = prior;
    }
});
