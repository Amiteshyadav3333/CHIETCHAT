// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import IndiaBrowser from './IndiaBrowser';

vi.mock('axios', () => ({ default: { post: vi.fn() } }));

it('retries a failed search, refreshes results on a category change, and previews media inside the app', async () => {
    const original = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    axios.post.mockRejectedValueOnce(new Error('Offline'))
        .mockResolvedValueOnce({ data: { results: [{ title: 'India', url: 'https://india.gov.in' }] } })
        .mockResolvedValueOnce({ data: { results: [{ title: 'Video', url: 'https://www.youtube.com/watch?v=abcdefghijk' }] } });
    const button = label => [...host.querySelectorAll('button')].find(node => node.textContent.trim() === label);
    const location = window.location.href;
    try {
        await act(async () => root.render(<IndiaBrowser onClose={() => {}} />));
        const input = host.querySelector('input');
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'India');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
        expect(host.querySelector('[role="alert"]').textContent).toContain('could not load');
        await act(async () => button('Try again').click());
        expect(host.querySelector('.ib-result strong').textContent).toBe('India');
        await act(async () => button('Videos').click());
        expect(axios.post).toHaveBeenLastCalledWith('/api/business/local/search', { q: 'India', category: 'videos' }, expect.any(Object));
        await act(async () => host.querySelector('.ib-result').click());
        expect(host.querySelector('iframe').src).toBe('https://www.youtube-nocookie.com/embed/abcdefghijk');
        expect(window.location.href).toBe(location);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        globalThis.IS_REACT_ACT_ENVIRONMENT = original;
    }
});
