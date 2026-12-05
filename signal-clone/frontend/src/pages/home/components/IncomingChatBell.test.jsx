// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IncomingChatBell from './IncomingChatBell';

describe('IncomingChatBell', () => {
    const bell = { bellId: 'bell-1', callerName: 'Amit' };
    const voiceData = 'data:audio/wav;base64,AAAA';
    let container;
    let root;
    let speech;
    let play;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.useFakeTimers();
        speech = { speak: vi.fn(), cancel: vi.fn() };
        vi.stubGlobal('speechSynthesis', speech);
        vi.stubGlobal('SpeechSynthesisUtterance', class {
            constructor(text) { this.text = text; }
        });
        play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
        vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('repeats the full text after speech ends and displays no stop control', () => {
        act(() => root.render(<IncomingChatBell bell={{ ...bell, message: 'Please call me.' }} />));
        expect(container.textContent).toContain('Please call me.');
        expect(container.querySelector('button')).toBeNull();
        expect(speech.speak).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(3000);
        expect(speech.speak).toHaveBeenCalledTimes(1);
        speech.speak.mock.calls[0][0].onend();
        vi.advanceTimersByTime(550);
        expect(speech.speak).toHaveBeenCalledTimes(2);
        expect(speech.speak.mock.calls[1][0].text).toBe('Please call me.');
    });

    it('automatically loops a voice-only bell without media controls', () => {
        act(() => root.render(<IncomingChatBell bell={{ ...bell, voiceData }} />));
        const voice = container.querySelector('audio');
        expect(play).toHaveBeenCalledTimes(1);
        expect(voice.loop).toBe(true);
        expect(voice.controls).toBe(false);
    });

    it('alternates text and voice when a bell contains both', () => {
        act(() => root.render(<IncomingChatBell bell={{ ...bell, message: 'Hello', voiceData }} />));
        const voice = container.querySelector('audio');
        expect(play).not.toHaveBeenCalled();
        speech.speak.mock.calls[0][0].onend();
        vi.advanceTimersByTime(550);
        expect(play).toHaveBeenCalledTimes(1);
        expect(voice.loop).toBe(false);
        voice.dispatchEvent(new Event('ended'));
        expect(speech.speak).toHaveBeenCalledTimes(2);
    });

    it('clears a scheduled repeat when the listener unmounts', () => {
        act(() => root.render(<IncomingChatBell bell={{ ...bell, message: 'Hello' }} />));
        speech.speak.mock.calls[0][0].onend();
        act(() => root.render(null));
        vi.advanceTimersByTime(550);
        expect(speech.speak).toHaveBeenCalledTimes(1);
        expect(speech.cancel).toHaveBeenCalledTimes(1);
    });
});
