// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useChatPreferences } from './useChatPreferences';

let root;
let preferences;

function Harness({ user }) {
    preferences = useChatPreferences(user);
    return null;
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const storage = new Map();
    vi.stubGlobal('localStorage', {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: key => storage.delete(key),
    });
    root = createRoot(document.createElement('div'));
});

afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
});

it.each([null, 'white'])('uses dark for a fresh or legacy default (%s)', stored => {
    if (stored) localStorage.setItem('chat_wallpaper', stored);
    act(() => root.render(<Harness />));
    expect(preferences.wallpaper).toBe('gradient');
});

it('preserves a saved account choice and an explicit local white selection', () => {
    act(() => root.render(<Harness user={{ uiPreferences: { wallpaper: 'ocean' } }} />));
    expect(preferences.wallpaper).toBe('ocean');
    act(() => preferences.setWallpaper('white'));
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    act(() => root.render(<Harness />));
    expect(preferences.wallpaper).toBe('white');
});
