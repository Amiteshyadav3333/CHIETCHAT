// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import { ChatInfoDrawer } from './ChatInfoDrawer';

vi.mock('axios', () => ({ default: { post: vi.fn() } }));
vi.mock('../../../components/ChatPreferences', () => ({ default: () => null }));
vi.mock('../../../components/AvatarZoom', () => ({ default: () => null }));
vi.mock('../../../components/TelegramGroupInfo', () => ({ default: () => null }));

it('opens the report form and shows success only after the API confirms', async () => {
    const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const opener = document.createElement('button');
    const host = document.createElement('div');
    document.body.append(opener, host);
    opener.focus();
    const root = createRoot(host);
    const setShowInfoPanel = vi.fn();
    const contact = { id: 42, username: 'Alex' };
    const startCall = vi.fn();
    axios.post.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({});
    try {
        await act(async () => root.render(<ChatInfoDrawer showInfoPanel setShowInfoPanel={setShowInfoPanel}
            visibleActiveChat={{ id: 5, name: 'Alex' }} user={{}} token="test-token"
            getOtherParticipant={() => contact} blockedUsers={[]} formatLastSeen={() => ''} startCall={startCall} />));
        expect(document.activeElement).toBe(host.querySelector('[aria-label="Close Contact Info"]'));
        const settings = [...host.querySelectorAll('button')].find(button => button.textContent.trim() === 'Main Settings');
        expect(settings.getAttribute('aria-expanded')).toBe('false');
        expect(host.textContent).not.toContain('Report User');
        expect(host.textContent).not.toContain('Video Call');
        await act(async () => settings.click());
        expect(settings.getAttribute('aria-expanded')).toBe('true');
        await act(async () => settings.click());
        expect(host.textContent).not.toContain('Report User');
        await act(async () => settings.click());
        const lastSeen = [...host.querySelectorAll('button')].find(button => button.textContent.trim() === 'Last seen');
        expect(lastSeen.getAttribute('aria-expanded')).toBe('false');
        await act(async () => lastSeen.click());
        expect(lastSeen.getAttribute('aria-expanded')).toBe('true');
        const reportButton = [...host.querySelectorAll('button')].find(button => button.textContent.trim() === 'Report User');
        await act(async () => reportButton.click());
        expect(lastSeen.getAttribute('aria-expanded')).toBe('false');
        expect(reportButton.getAttribute('aria-expanded')).toBe('true');
        host.querySelector('textarea').value = 'Unwanted messages';
        const submit = () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await act(async () => submit());
        expect(host.querySelector('[role="status"]').textContent).toBe('Could not submit report.');
        await act(async () => submit());
        expect(axios.post).toHaveBeenLastCalledWith('/api/user/report', { userId: 42, reason: 'Unwanted messages' }, expect.any(Object));
        expect(host.querySelector('[role="status"]').textContent).toBe('Report submitted.');
        const video = [...host.querySelectorAll('button')].find(button => button.textContent.trim() === 'Video Call');
        await act(async () => video.click());
        expect(setShowInfoPanel).toHaveBeenCalledWith(false);
        expect(startCall).toHaveBeenCalledWith('video');
    } finally {
        await act(async () => root.unmount());
        expect(document.activeElement).toBe(opener);
        host.remove();
        opener.remove();
        globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
    }
});
