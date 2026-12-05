import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import {
    SpeakerWaveIcon,
    MusicalNoteIcon,
    ArrowUpTrayIcon,
    PlayIcon,
    StopIcon,
    TrashIcon,
    CheckCircleIcon,
    ExclamationCircleIcon,
} from '@heroicons/react/24/outline';
import {
    MESSAGE_SOUND_PRESETS,
    CALL_RINGTONE_PRESETS,
    getSoundSetting,
    setSoundPreset,
    saveCustomAudioFile,
    removeCustomAudio,
    previewSound,
    contactRingtoneKey,
    getCallRingtoneScope,
    getSoundAudio,
    isOnlineRingtoneUrl,
    setOnlineRingtone,
} from '../utils/customNotificationSounds';

export default function ChatSoundPreferences({ chatId, accountId, contactId }) {
    const profileKey = contactRingtoneKey(accountId, contactId);
    const callScope = profileKey || chatId;
    const [msgConfig, setMsgConfig] = useState(() => getSoundSetting(chatId, 'msg'));
    const [callConfig, setCallConfig] = useState(() => getSoundSetting(getCallRingtoneScope(chatId, profileKey), 'call'));
    const [previewing, setPreviewing] = useState(null); // 'msg' | 'call' | null
    const [statusMsg, setStatusMsg] = useState(null);
    const [songPickerOpen, setSongPickerOpen] = useState(false);
    const [songQuery, setSongQuery] = useState('');
    const [audioLink, setAudioLink] = useState('');
    const [songResults, setSongResults] = useState([]);
    const [searching, setSearching] = useState(false);
    const [searchMessage, setSearchMessage] = useState('');
    const previewRequest = useRef(0);
    const songSearchRef = useRef(null);

    const activePreviewControllerRef = useRef(null);
    const msgFileInputRef = useRef(null);
    const callFileInputRef = useRef(null);

    useEffect(() => {
        setMsgConfig(getSoundSetting(chatId, 'msg'));
        setCallConfig(getSoundSetting(getCallRingtoneScope(chatId, profileKey), 'call'));
    }, [chatId, profileKey]);

    useEffect(() => {
        const handleUpdate = (e) => {
            const { chatId: changedScope, type } = e.detail || {};
            if (type === 'msg' && changedScope === String(chatId)) setMsgConfig(getSoundSetting(chatId, type));
            if (type === 'call' && [String(chatId), profileKey].includes(changedScope)) {
                setCallConfig(getSoundSetting(getCallRingtoneScope(chatId, profileKey), type));
            }
        };
        window.addEventListener('cheetchat-sound-config-updated', handleUpdate);
        return () => {
            window.removeEventListener('cheetchat-sound-config-updated', handleUpdate);
            songSearchRef.current?.abort();
            stopCurrentPreview();
        };
    }, [chatId, profileKey]);

    const stopCurrentPreview = () => {
        previewRequest.current += 1;
        if (activePreviewControllerRef.current) {
            try {
                activePreviewControllerRef.current.stop();
            } catch {
                // ignore
            }
            activePreviewControllerRef.current = null;
        }
        setPreviewing(null);
    };

    const startPreview = (type, presetId, source, previewKey) => {
        const controller = previewSound(type, presetId, source, () => {
            if (activePreviewControllerRef.current !== controller) return;
            stopCurrentPreview();
            setStatusMsg({ type: 'error', text: 'This audio could not be played. Try another song or upload a file.' });
        });
        activePreviewControllerRef.current = controller;
        setPreviewing(previewKey);
        setTimeout(() => {
            if (activePreviewControllerRef.current === controller) stopCurrentPreview();
        }, type === 'msg' ? 1200 : 7000);
    };

    const handlePreview = async (type) => {
        stopCurrentPreview();
        if (previewing === type) return;
        const request = previewRequest.current;
        const config = type === 'msg' ? msgConfig : callConfig;
        const scope = type === 'call' ? getCallRingtoneScope(chatId, profileKey) : chatId;
        const source = config.hasCustomAudio ? await getSoundAudio(scope, type, config) : null;
        if (previewRequest.current !== request) return;
        if (config.hasCustomAudio && !source) {
            setStatusMsg({ type: 'error', text: 'The saved audio could not be found. Choose the song again.' });
            return;
        }
        startPreview(type, config.presetId, source, type);
    };

    const searchSongs = async (event) => {
        event.preventDefault();
        const query = songQuery.trim();
        if (query.length < 2) return;
        songSearchRef.current?.abort();
        const request = new AbortController();
        songSearchRef.current = request;
        setSearching(true);
        setSongResults([]);
        setSearchMessage('');
        try {
            const { data } = await axios.get('/api/music/search', {
                params: { q: query, limit: 12 },
                signal: request.signal,
            });
            if (request.signal.aborted) return;
            const results = (data.tracks || []).filter(track => isOnlineRingtoneUrl(track.previewUrl));
            setSongResults(results);
            if (!results.length) setSearchMessage(data.warning ? 'Song search is temporarily unavailable.' : 'No songs with playable previews found.');
        } catch {
            if (!request.signal.aborted) setSearchMessage('Song search failed. Try again.');
        } finally {
            if (!request.signal.aborted) setSearching(false);
        }
    };

    const chooseSong = (track) => {
        try {
            stopCurrentPreview();
            setOnlineRingtone(callScope, track);
            setStatusMsg({ type: 'success', text: 'Ringtone saved on this device.' });
            setSongPickerOpen(false);
        } catch (error) {
            setStatusMsg({ type: 'error', text: error.message || 'Could not save ringtone.' });
        }
    };

    const handlePresetChange = (type, presetId) => {
        stopCurrentPreview();
        const scope = type === 'call' ? callScope : chatId;
        setSoundPreset(scope, type, presetId);
        const updated = getSoundSetting(scope, type);
        if (type === 'msg') setMsgConfig(updated);
        else setCallConfig(updated);

        // Quick audio feedback of chosen preset
        startPreview(type, presetId, null, type);
    };

    const handleFileUpload = async (type, event) => {
        const file = event.target.files?.[0];
        if (!file) return;

        if (!file.type.startsWith('audio/') && !/\.(mp3|wav|m4a|aac|ogg|opus|flac)$/i.test(file.name)) {
            setStatusMsg({ type: 'error', text: 'Please select a valid audio file.' });
            return;
        }

        try {
            stopCurrentPreview();
            const scope = type === 'call' ? callScope : chatId;
            await saveCustomAudioFile(scope, type, file);
            const updated = getSoundSetting(scope, type);
            if (type === 'msg') setMsgConfig(updated);
            else setCallConfig(updated);

            setStatusMsg({
                type: 'success',
                text: `${type === 'msg' ? 'Message tone' : 'Call ringtone'} updated to "${file.name}"!`,
            });
            setTimeout(() => setStatusMsg(null), 3500);
        } catch {
            setStatusMsg({ type: 'error', text: 'Failed to upload audio file. Try a smaller file.' });
        } finally {
            if (event.target) event.target.value = '';
        }
    };

    const handleReset = async (type) => {
        stopCurrentPreview();
        const scope = type === 'call' ? callScope : chatId;
        await removeCustomAudio(scope, type);
        const updated = getSoundSetting(scope, type);
        if (type === 'msg') setMsgConfig(updated);
        else setCallConfig(updated);

        setStatusMsg({
            type: 'success',
            text: `Reset ${type === 'msg' ? 'message tone' : 'call ringtone'} to default.`,
        });
        setTimeout(() => setStatusMsg(null), 2500);
    };

    return (
        <div className="space-y-4 rounded-2xl border border-gray-800 bg-[#16222a]/90 p-4 shadow-lg backdrop-blur">
            {statusMsg && (
                <div
                    role="status"
                    className={`flex items-center gap-2 rounded-xl p-2.5 text-xs ${
                        statusMsg.type === 'success'
                            ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800/60'
                            : 'bg-rose-950/60 text-rose-300 border border-rose-800/60'
                    }`}
                >
                    {statusMsg.type === 'success' ? (
                        <CheckCircleIcon className="h-4 w-4 shrink-0 text-emerald-400" />
                    ) : (
                        <ExclamationCircleIcon className="h-4 w-4 shrink-0 text-rose-400" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{statusMsg.text}</span>
                </div>
            )}

            {chatId && <div className="rounded-xl border border-gray-800 bg-[#1f2c34] p-3.5 transition">
                <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                        <SpeakerWaveIcon className="h-4 w-4 text-emerald-400" />
                        <span className="text-xs font-semibold text-white">Message Sound</span>
                    </div>
                </div>

                {msgConfig.hasCustomAudio && (
                    <div className="mb-2 flex items-center justify-between rounded-lg bg-black/25 px-2.5 py-1.5 text-xs text-gray-300">
                        <span className="truncate pr-2 font-mono text-[11px] text-emerald-300">
                            🎵 {msgConfig.fileName || 'Custom message sound'}
                        </span>
                        <button
                            type="button"
                            onClick={() => handleReset('msg')}
                            className="text-gray-400 hover:text-rose-400 p-1"
                            title="Remove custom audio and use preset"
                        >
                            <TrashIcon className="h-3.5 w-3.5" />
                        </button>
                    </div>
                )}

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto]">
                    <select
                        aria-label="Message sound"
                        value={msgConfig.hasCustomAudio ? 'custom' : msgConfig.presetId}
                        onChange={(e) => {
                            if (e.target.value === 'upload') {
                                msgFileInputRef.current?.click();
                            } else if (e.target.value !== 'custom') {
                                handlePresetChange('msg', e.target.value);
                            }
                        }}
                        className="rounded-lg border border-gray-700 bg-[#111b21] px-2.5 py-2 text-xs text-white outline-none focus:border-[#00a884]"
                    >
                        {MESSAGE_SOUND_PRESETS.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.name} ({p.duration})
                            </option>
                        ))}
                        {msgConfig.hasCustomAudio && (
                            <option value="custom">★ Custom: {msgConfig.fileName || 'Uploaded'}</option>
                        )}
                        <option value="upload">📁 Choose audio from device/gallery…</option>
                    </select>

                    <button
                        type="button"
                        onClick={() => handlePreview('msg')}
                        className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                            previewing === 'msg'
                                ? 'bg-emerald-500 text-black shadow-lg shadow-emerald-500/20'
                                : 'bg-gray-800 text-gray-200 hover:bg-gray-700'
                        }`}
                        title="Test sound preview"
                    >
                        {previewing === 'msg' ? (
                            <>
                                <StopIcon className="h-3.5 w-3.5" />
                                <span>Stop</span>
                            </>
                        ) : (
                            <>
                                <PlayIcon className="h-3.5 w-3.5 text-emerald-400" />
                                <span>Play</span>
                            </>
                        )}
                    </button>

                    <button
                        type="button"
                        onClick={() => msgFileInputRef.current?.click()}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-gray-700 bg-[#111b21] px-2.5 py-2 text-xs font-medium text-gray-300 hover:border-gray-600 hover:text-white"
                        title="Upload sound file from gallery or storage"
                    >
                        <ArrowUpTrayIcon className="h-3.5 w-3.5 text-[#00a884]" />
                        <span className="hidden sm:inline">Upload</span>
                    </button>
                    <input
                        ref={msgFileInputRef}
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={(e) => handleFileUpload('msg', e)}
                    />
                </div>
            </div>}

            {/* Call ringtone */}
            <div className="rounded-xl border border-gray-800 bg-[#1f2c34] p-3.5 transition">
                <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                        <MusicalNoteIcon className="h-4 w-4 text-cyan-400" />
                        <span className="text-xs font-semibold text-white">Call Ringtone</span>
                    </div>
                </div>

                {callConfig.hasCustomAudio && (
                    <div className="mb-2 flex items-center justify-between rounded-lg bg-black/25 px-2.5 py-1.5 text-xs text-gray-300">
                        <span className="truncate pr-2 font-mono text-[11px] text-cyan-300">
                            🎶 {callConfig.fileName || 'Custom call ringtone'}
                        </span>
                        <button
                            type="button"
                            onClick={() => handleReset('call')}
                            className="text-gray-400 hover:text-rose-400 p-1"
                            title="Remove custom song and use preset ringtone"
                        >
                            <TrashIcon className="h-3.5 w-3.5" />
                        </button>
                    </div>
                )}

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto]">
                    <select
                        aria-label="Call ringtone"
                        value={callConfig.hasCustomAudio ? 'custom' : callConfig.presetId}
                        onChange={(e) => {
                            if (e.target.value === 'upload') {
                                callFileInputRef.current?.click();
                            } else if (e.target.value !== 'custom') {
                                handlePresetChange('call', e.target.value);
                            }
                        }}
                        className="rounded-lg border border-gray-700 bg-[#111b21] px-2.5 py-2 text-xs text-white outline-none focus:border-[#3390ec]"
                    >
                        {CALL_RINGTONE_PRESETS.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.name} ({p.tempo})
                            </option>
                        ))}
                        {callConfig.hasCustomAudio && (
                            <option value="custom">★ Custom: {callConfig.fileName || 'Uploaded Song'}</option>
                        )}
                        <option value="upload">📁 Choose song from device/gallery…</option>
                    </select>

                    <button
                        type="button"
                        onClick={() => handlePreview('call')}
                        className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                            previewing === 'call'
                                ? 'bg-cyan-500 text-black shadow-lg shadow-cyan-500/20'
                                : 'bg-gray-800 text-gray-200 hover:bg-gray-700'
                        }`}
                        title="Test ringtone preview"
                    >
                        {previewing === 'call' ? (
                            <>
                                <StopIcon className="h-3.5 w-3.5" />
                                <span>Stop</span>
                            </>
                        ) : (
                            <>
                                <PlayIcon className="h-3.5 w-3.5 text-cyan-400" />
                                <span>Play</span>
                            </>
                        )}
                    </button>

                    <button
                        type="button"
                        onClick={() => callFileInputRef.current?.click()}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-gray-700 bg-[#111b21] px-2.5 py-2 text-xs font-medium text-gray-300 hover:border-gray-600 hover:text-white"
                        title="Upload song or ringtone from gallery or storage"
                    >
                        <ArrowUpTrayIcon className="h-3.5 w-3.5 text-cyan-400" />
                        <span className="hidden sm:inline">Upload</span>
                    </button>
                    <input
                        ref={callFileInputRef}
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={(e) => handleFileUpload('call', e)}
                    />
                </div>
                <button type="button" aria-expanded={songPickerOpen} onClick={() => {
                    if (songPickerOpen) {
                        stopCurrentPreview();
                        songSearchRef.current?.abort();
                        setSearching(false);
                    }
                    setSongPickerOpen(!songPickerOpen);
                }}
                    className="mt-3 inline-flex min-h-10 items-center rounded-lg border border-cyan-700 px-3 text-sm font-semibold text-cyan-200 hover:bg-cyan-950">
                    Find a song online
                </button>
                {songPickerOpen && (
                    <div className="mt-3 space-y-3">
                        <form onSubmit={searchSongs} className="flex flex-wrap gap-2">
                            <input aria-label="Search songs" placeholder="Song or artist" value={songQuery} maxLength={120}
                                onChange={event => setSongQuery(event.target.value)}
                                className="min-w-0 flex-1 rounded-lg border border-gray-700 bg-[#111b21] px-3 py-2 text-white" />
                            <button type="submit" disabled={searching || songQuery.trim().length < 2}
                                className="rounded-lg bg-cyan-950 px-3 py-2 text-sm font-semibold text-cyan-100 disabled:opacity-50">
                                {searching ? 'Searching…' : 'Search'}
                            </button>
                        </form>
                        {searchMessage && <p role="status" className="text-sm text-gray-300">{searchMessage}</p>}
                        {songResults.length > 0 && (
                            <ul className="max-h-64 space-y-2 overflow-y-auto" aria-label="Song previews">
                                {songResults.map(track => (
                                    <li key={track.id} className="rounded-lg bg-black/20 p-2">
                                        <p className="break-words text-sm font-semibold text-white">{track.title}</p>
                                        <p className="break-words text-xs text-gray-400">{track.artist}</p>
                                        <div className="mt-1 flex flex-wrap gap-2">
                                            <button type="button" className="min-h-9 px-2 text-sm text-cyan-200" onClick={() => {
                                                stopCurrentPreview();
                                                if (previewing !== track.id) startPreview('call', 'default', track.previewUrl, track.id);
                                            }}>{previewing === track.id ? 'Stop preview' : 'Preview'}</button>
                                            <button type="button" className="min-h-9 rounded-lg bg-cyan-950 px-2 text-sm text-cyan-100"
                                                onClick={() => chooseSong(track)}>Use as ringtone</button>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        )}
                        <form onSubmit={event => {
                            event.preventDefault();
                            chooseSong({ title: 'Linked audio', previewUrl: audioLink.trim() });
                        }} className="flex flex-wrap gap-2">
                            <input type="url" aria-label="Direct audio link" placeholder="Direct HTTPS audio link" value={audioLink}
                                onChange={event => setAudioLink(event.target.value)}
                                className="min-w-0 flex-1 rounded-lg border border-gray-700 bg-[#111b21] px-3 py-2 text-white" required />
                            <button type="submit" className="rounded-lg bg-cyan-950 px-3 py-2 text-sm text-cyan-100">Use link</button>
                        </form>
                    </div>
                )}
            </div>
        </div>
    );
}
