import { describe, expect, it } from 'vitest';
import { applyCallQuality, callMediaConstraints, guestCallMediaConstraints, guestVideoProfiles, initialGuestQuality, optimizeCallSdp, updateCallQuality } from './mediaPolicy';

describe('call media policy', () => {
    it('keeps voice calls audio-only and video calls device-aware', () => {
        expect(callMediaConstraints('voice').video).toBe(false);
        expect(callMediaConstraints('video', 'environment').video.facingMode).toBe('environment');
    });

    it('adds resilient Opus parameters to SDP', () => {
        const source = 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96 98\r\na=rtpmap:96 VP8/90000\r\na=rtpmap:98 VP9/90000\r\n';
        const result = optimizeCallSdp(source);
        expect(result).toContain('useinbandfec=1');
        expect(result).toContain('maxaveragebitrate=64000');
        expect(result).toContain('minptime=10');
        expect(result).not.toContain('useinbandfec=0');
        expect(result).toContain('m=video 9 UDP/TLS/RTP/SAVPF 96 98');
    });

    it('reduces video load under voice jitter and waits for sustained recovery', () => {
        const stats = new Map([
            ['pair', { type: 'candidate-pair', nominated: true, state: 'succeeded', availableOutgoingBitrate: 2_000_000 }],
            ['audio', { type: 'remote-inbound-rtp', kind: 'audio', jitter: 0.08 }],
        ]);
        let quality = updateCallQuality({ level: 0, goodSamples: 0 }, stats, 1);
        expect(quality.level).toBe(1);
        stats.delete('audio');
        for (let sample = 0; sample < 2; sample += 1) {
            quality = updateCallQuality(quality, stats, 1);
            expect(quality.level).toBe(1);
        }
        expect(updateCallQuality(quality, stats, 1).level).toBe(0);
        expect(updateCallQuality(quality, stats, 4).level).toBe(2);
    });

    it('requests HD when available and starts conservatively on metered networks', () => {
        expect(guestCallMediaConstraints('voice').video).toBe(false);
        expect(guestCallMediaConstraints('video').video).toMatchObject({
            width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 },
        });
        expect(initialGuestQuality({ saveData: true }).level).toBe(2);
        expect(initialGuestQuality({ effectiveType: '3g' }).level).toBe(2);
        expect(initialGuestQuality(undefined).level).toBe(1);
    });

    it('degrades guest video under packet loss and only returns to HD after sustained recovery', () => {
        const stats = new Map([
            ['pair', { type: 'candidate-pair', nominated: true, state: 'succeeded', availableOutgoingBitrate: 2_500_000 }],
            ['video', { type: 'remote-inbound-rtp', kind: 'video', fractionLost: 0.12 }],
        ]);
        const update = (state, count = 1) => updateCallQuality(state, stats, count, guestVideoProfiles);
        expect(update({ level: 1, goodSamples: 0 }).level).toBe(2);
        stats.delete('video');
        let quality = initialGuestQuality();
        quality = update(update(quality));
        expect(quality.level).toBe(1);
        expect(update(quality).level).toBe(0);
        expect(update(quality, 4).level).toBe(2);
    });

    it('uses healthy remote feedback when outgoing bitrate stats are unavailable', () => {
        const stats = new Map([['video', {
            type: 'remote-inbound-rtp', kind: 'video', fractionLost: 0.01, roundTripTime: 0.12,
        }]]);
        expect(updateCallQuality({ level: 1, goodSamples: 2 }, stats, 1, guestVideoProfiles).level).toBe(0);
    });

    it('sets a separate audio budget and caps the video sender', async () => {
        const makeSender = kind => {
            const encoding = {};
            return { track: { kind }, encoding, getParameters: () => ({ encodings: [encoding] }), setParameters: async () => {} };
        };
        const audio = makeSender('audio');
        const video = makeSender('video');
        await applyCallQuality({ getSenders: () => [audio, video] }, 2, video.track);
        expect(audio.encoding).toEqual({ maxBitrate: 64000 });
        expect(video.encoding).toEqual({ maxBitrate: 200000, maxFramerate: 12, scaleResolutionDownBy: 1.5 });
    });
});
