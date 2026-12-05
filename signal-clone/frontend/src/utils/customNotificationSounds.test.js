// @vitest-environment jsdom
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import {
    MESSAGE_SOUND_PRESETS,
    CALL_RINGTONE_PRESETS,
    getSoundSetting,
    setSoundPreset,
    playMessageNotification,
    startCallRingtone,
    removeCustomAudio,
    contactRingtoneKey,
    getCallRingtoneScope,
    setOnlineRingtone,
    saveCustomAudioFile,
} from './customNotificationSounds';

import { indexedDB } from 'fake-indexeddb';

let storageMap;

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
    storageMap = new Map();
    Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
            setItem: (key, val) => storageMap.set(key, String(val)),
            removeItem: (key) => storageMap.delete(key),
            clear: () => storageMap.clear(),
            get length() { return storageMap.size; },
        },
    });
    vi.clearAllMocks();
});

describe('customNotificationSounds', () => {
    it('exposes built-in message presets and call ringtone presets', () => {
        expect(MESSAGE_SOUND_PRESETS.length).toBeGreaterThanOrEqual(5);
        expect(CALL_RINGTONE_PRESETS.length).toBeGreaterThanOrEqual(5);
        expect(MESSAGE_SOUND_PRESETS.some(p => p.id === 'pop')).toBe(true);
        expect(MESSAGE_SOUND_PRESETS.some(p => p.id === 'chime')).toBe(true);
        expect(CALL_RINGTONE_PRESETS.some(p => p.id === 'marimba')).toBe(true);
    });

    it('returns default config when no custom settings exist for a chat', () => {
        const msgConfig = getSoundSetting('chat_101', 'msg');
        expect(msgConfig.presetId).toBe('default');
        expect(msgConfig.hasCustomAudio).toBe(false);
        expect(msgConfig.fileName).toBe('');

        const callConfig = getSoundSetting('chat_101', 'call');
        expect(callConfig.presetId).toBe('default');
        expect(callConfig.hasCustomAudio).toBe(false);
    });

    it('saves and reads sound preset per chat', () => {
        setSoundPreset('chat_user_1', 'msg', 'chime');
        setSoundPreset('chat_user_1', 'call', 'marimba');

        const msgConfig = getSoundSetting('chat_user_1', 'msg');
        expect(msgConfig.presetId).toBe('chime');

        const callConfig = getSoundSetting('chat_user_1', 'call');
        expect(callConfig.presetId).toBe('marimba');

        // Other chats remain independent
        const otherMsgConfig = getSoundSetting('chat_user_2', 'msg');
        expect(otherMsgConfig.presetId).toBe('default');
    });

    it('does not play sound when chat is muted or global message_sounds is 0', async () => {
        window.localStorage.setItem('message_sounds', '0');
        await expect(playMessageNotification('chat_101', { isMuted: false })).resolves.toBeUndefined();

        window.localStorage.setItem('message_sounds', '1');
        await expect(playMessageNotification('chat_101', { isMuted: true })).resolves.toBeUndefined();
    });

    it('returns a callable controller when starting call ringtone', () => {
        const controller = startCallRingtone('chat_group_99', { playSound: true });
        expect(controller).toBeDefined();
        expect(typeof controller.stop).toBe('function');
        expect(() => controller.stop()).not.toThrow();
    });

    it('resets custom audio and reverts to default preset', async () => {
        setSoundPreset('chat_reset_test', 'msg', 'pop');
        await removeCustomAudio('chat_reset_test', 'msg');

        const setting = getSoundSetting('chat_reset_test', 'msg');
        expect(setting.presetId).toBe('default');
        expect(setting.hasCustomAudio).toBe(false);
    });

    it('selects the caller profile before the chat preference, across chat IDs', async () => {
        const profileKey = contactRingtoneKey(10, 20);
        const source = 'https://audio-ssl.itunes.apple.com/example.m4a';
        setOnlineRingtone(profileKey, { title: 'Song', artist: 'Artist', previewUrl: source });
        expect(getCallRingtoneScope(100, profileKey)).toBe(profileKey);
        expect(getCallRingtoneScope(900, contactRingtoneKey(11, 20))).toBe(900);

        const player = Object.assign(new EventTarget(), { play: vi.fn().mockResolvedValue(), pause: vi.fn() });
        const audio = vi.fn(function Audio() { return player; });
        vi.stubGlobal('Audio', audio);

        const call = startCallRingtone(900, { profileKey });
        await Promise.resolve();
        expect(audio).toHaveBeenCalledWith(source);
        expect(player.loop).toBe(true);
        expect(player.play).toHaveBeenCalledOnce();
        call.stop();
        expect(player.pause).toHaveBeenCalledOnce();
    });

    it('replaces a custom song when the user switches to a preset', () => {
        const key = contactRingtoneKey(10, 21);
        setOnlineRingtone(key, { title: 'Song', previewUrl: 'https://example.com/song.mp3' });
        setSoundPreset(key, 'call', 'retro');
        expect(getSoundSetting(key, 'call')).toEqual({ presetId: 'retro', hasCustomAudio: false, fileName: '' });
        expect(() => setOnlineRingtone(key, { previewUrl: 'javascript:alert(1)' })).toThrow();
    });

    it('waits for the audio upload to persist before marking the ringtone saved', async () => {
        vi.stubGlobal('indexedDB', indexedDB);
        const key = contactRingtoneKey(10, 22);
        const file = new File(['audio-bytes'], 'song.mp3', { type: 'application/octet-stream' });
        const result = await saveCustomAudioFile(key, 'call', file);
        expect(result.audioData).toMatch(/^data:audio\/mpeg;base64,/);
        expect(getSoundSetting(key, 'call').hasCustomAudio).toBe(true);
        vi.stubGlobal('indexedDB', undefined);
        const failedKey = contactRingtoneKey(10, 23);
        await expect(saveCustomAudioFile(failedKey, 'call', file)).rejects.toThrow();
        expect(getSoundSetting(failedKey, 'call').hasCustomAudio).toBe(false);
    });

    it('retries a browser-blocked ringtone when the user interacts', async () => {
        const key = contactRingtoneKey(10, 25);
        setOnlineRingtone(key, { previewUrl: 'https://example.com/song.mp3' });
        const play = vi.fn()
            .mockRejectedValueOnce(new DOMException('Autoplay blocked', 'NotAllowedError'))
            .mockResolvedValue();
        const player = Object.assign(new EventTarget(), { play, pause: vi.fn() });
        vi.stubGlobal('Audio', function Audio() { return player; });

        const call = startCallRingtone(100, { profileKey: key });
        await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
        window.dispatchEvent(new Event('pointerdown'));
        expect(play).toHaveBeenCalledTimes(2);
        call.stop();
        window.dispatchEvent(new Event('keydown'));
        expect(play).toHaveBeenCalledTimes(2);
    });

    it('does not start async ringtone playback after a call has ended', async () => {
        const key = contactRingtoneKey(10, 24);
        setOnlineRingtone(key, { previewUrl: 'https://example.com/song.mp3' });
        const audio = vi.fn();
        vi.stubGlobal('Audio', audio);
        startCallRingtone(100, { profileKey: key }).stop();
        await Promise.resolve();
        expect(audio).not.toHaveBeenCalled();
    });

    it('supports global sound settings and presets', () => {
        const { getGlobalSoundSetting, setGlobalSoundPreset } = require('./customNotificationSounds');
        const initial = getGlobalSoundSetting('msg');
        expect(initial.presetId).toBe('default');

        setGlobalSoundPreset('msg', 'chime');
        const updated = getGlobalSoundSetting('msg');
        expect(updated.presetId).toBe('chime');

        setGlobalSoundPreset('call', 'zen');
        const callUpdated = getGlobalSoundSetting('call');
        expect(callUpdated.presetId).toBe('zen');
    });
});
