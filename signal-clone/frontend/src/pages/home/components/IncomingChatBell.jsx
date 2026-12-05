import React, { useEffect } from 'react';

const IncomingChatBell = ({ bell }) => {
    const voiceRef = React.useRef(null);
    const message = String(bell.message || '').trim();

    useEffect(() => {
        const voice = voiceRef.current;
        const speech = window.speechSynthesis;
        const canSpeak = Boolean(message && speech && window.SpeechSynthesisUtterance);
        let active = true;
        let repeatTimer;
        let utterance;
        let speechFailed = false;
        let audioContext;
        let chimeTimer;

        const playChime = () => {
            try {
                const AudioContextClass = window.AudioContext || window.webkitAudioContext;
                if (!AudioContextClass) return;
                audioContext ||= new AudioContextClass();
                if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
                const now = audioContext.currentTime;
                [880, 1175].forEach((frequency, index) => {
                    const oscillator = audioContext.createOscillator();
                    const gain = audioContext.createGain();
                    const start = now + index * 0.13;
                    oscillator.type = 'sine';
                    oscillator.frequency.value = frequency;
                    gain.gain.setValueAtTime(0.0001, start);
                    gain.gain.exponentialRampToValueAtTime(0.14, start + 0.025);
                    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.34);
                    oscillator.connect(gain);
                    gain.connect(audioContext.destination);
                    oscillator.start(start);
                    oscillator.stop(start + 0.36);
                });
            } catch { /* The incoming bell remains visible without audio support. */ }
        };

        const startFallbackChime = () => {
            if (chimeTimer !== undefined) return;
            playChime();
            chimeTimer = window.setInterval(playChime, 1800);
        };

        const clearRetry = () => {
            window.removeEventListener('pointerdown', retryPlayback);
            window.removeEventListener('keydown', retryPlayback);
        };

        function retryPlayback(event) {
            if (!event.isTrusted) return;
            clearRetry();
            startPlayback();
        }

        const retryOnInteraction = () => {
            if (!active) return;
            window.addEventListener('pointerdown', retryPlayback);
            window.addEventListener('keydown', retryPlayback);
        };

        const playVoice = () => {
            voice.currentTime = 0;
            voice.play().catch(error => {
                if (!active) return;
                if (error.name === 'NotAllowedError') retryOnInteraction();
                else if (canSpeak && !speechFailed) {
                    voice.loop = false;
                    speakMessage(false);
                } else startFallbackChime();
            });
        };

        const speakMessage = (followWithVoice) => {
            if (!active) return;
            utterance = new window.SpeechSynthesisUtterance(message);
            utterance.lang = /[\u0900-\u097f]/.test(message) ? 'hi-IN' : 'en-IN';
            utterance.rate = 0.95;
            utterance.onend = () => {
                if (!active) return;
                // Wait for the message to finish before scheduling the next pass.
                repeatTimer = window.setTimeout(
                    () => followWithVoice ? playVoice() : speakMessage(false),
                    550,
                );
            };
            utterance.onerror = ({ error }) => {
                if (!active) return;
                speechFailed = error !== 'not-allowed';
                if (!speechFailed) retryOnInteraction();
                if (voice) {
                    voice.loop = true;
                    playVoice();
                } else if (error !== 'not-allowed') startFallbackChime();
            };
            speech.speak(utterance);
        };

        function startPlayback() {
            if (canSpeak && !speechFailed) {
                if (voice) {
                    voice.pause();
                    voice.loop = false;
                }
                speakMessage(Boolean(voice));
            } else if (voice) {
                voice.loop = true;
                playVoice();
            } else startFallbackChime();
        }

        const onVoiceEnded = () => speakMessage(true);
        if (voice && canSpeak) voice.addEventListener('ended', onVoiceEnded);
        startPlayback();

        return () => {
            active = false;
            window.clearTimeout(repeatTimer);
            window.clearInterval(chimeTimer);
            clearRetry();
            voice?.removeEventListener('ended', onVoiceEnded);
            voice?.pause();
            if (utterance) {
                utterance.onend = null;
                utterance.onerror = null;
                speech.cancel();
            }
            audioContext?.close().catch(() => {});
        };
    }, [message, bell.voiceData]);

    return (
        <div className="pointer-events-none fixed inset-x-3 top-3 z-[500] mx-auto max-w-sm rounded-2xl border border-amber-300/60 bg-[#21190b] p-4 text-white shadow-[0_0_45px_rgba(251,191,36,.35)]" role="alert" aria-label="Incoming chat bell">
            <div className="flex items-center gap-3">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-amber-400/20 text-3xl" aria-hidden="true">🔔</span>
                <div className="min-w-0 flex-1">
                    <p className="font-black">{bell.callerName} is calling your attention</p>
                    {message && <p className="mt-1 break-words text-sm text-amber-100">{message}</p>}
                    {bell.voiceData && <p className="mt-1 text-xs text-amber-100">Sent you a voice message</p>}
                    {!message && !bell.voiceData && <p className="mt-1 text-sm text-amber-100">Your contact rang the bell in chat.</p>}
                </div>
            </div>
            {bell.voiceData && <audio ref={voiceRef} src={bell.voiceData} preload="auto" />}
        </div>
    );
};

export default IncomingChatBell;
