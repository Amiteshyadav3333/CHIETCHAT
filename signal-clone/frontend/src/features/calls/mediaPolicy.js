// Opus fmtp uses the payload number, not the codec name. Only change the
// parameters of Opus inside its audio media section.
export const optimizeCallSdp = sdp => sdp.split(/(?=^m=)/m).map(section => {
    if (!section.startsWith('m=audio ')) return section;
    const opus = section.match(/^a=rtpmap:(\d+) opus\//im);
    if (!opus) return section;
    const prefix = `a=fmtp:${opus[1]} `;
    const newline = section.includes('\r\n') ? '\r\n' : '\n';
    const lines = section.split(newline);
    const fmtp = lines.findIndex(line => line.startsWith(prefix));
    const parameters = new Map(
        (fmtp < 0 ? [] : lines[fmtp].slice(prefix.length).split(';').filter(Boolean))
            .map(item => item.trim().split('=')),
    );
    parameters.set('stereo', '0');
    parameters.set('useinbandfec', '1');
    parameters.set('maxaveragebitrate', '64000');
    const line = prefix + [...parameters].map(([key, value]) => value === undefined ? key : `${key}=${value}`).join(';');
    if (fmtp < 0) lines.splice(lines.findIndex(line => line.startsWith(opus[0])) + 1, 0, line);
    else lines[fmtp] = line;
    return lines.join(newline);
}).join('');

export const callMediaConstraints = (callType, facingMode = 'user') => {
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    return callType === 'voice' ? { audio, video: false } : {
        audio,
        video: { width: { ideal: 960, max: 1280 }, height: { ideal: 540, max: 720 }, frameRate: { ideal: 24, max: 24 }, facingMode },
    };
};

export function guestCallMediaConstraints(callType) {
    const constraints = callMediaConstraints(callType);
    if (!constraints.video) return constraints;
    return {
        ...constraints,
        video: {
            ...constraints.video,
            width: { ideal: 1280, max: 1280 },
            height: { ideal: 720, max: 720 },
            frameRate: { ideal: 30, max: 30 },
        },
    };
}

export const guestVideoProfiles = [
    { maxBitrate: 1500000, maxFramerate: 30, scaleResolutionDownBy: 1 },
    { maxBitrate: 550000, maxFramerate: 20, scaleResolutionDownBy: 1.5 },
    { maxBitrate: 180000, maxFramerate: 12, scaleResolutionDownBy: 2.5 },
];

export function initialGuestQuality(connection) {
    const slow = connection?.saveData || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType);
    return { level: slow ? 2 : 1, goodSamples: 0 };
}

const videoProfiles = [
    { maxBitrate: 850000, maxFramerate: 24, scaleResolutionDownBy: 1 },
    { maxBitrate: 450000, maxFramerate: 18, scaleResolutionDownBy: 1.5 },
    { maxBitrate: 200000, maxFramerate: 12, scaleResolutionDownBy: 2 },
];

export function updateCallQuality(state, stats, peerCount, profiles = videoProfiles) {
    const reports = [...stats.values()];
    const selectedId = reports.find(row => row.type === 'transport' && row.selectedCandidatePairId)?.selectedCandidatePairId;
    const pair = stats.get(selectedId) || reports.find(row => row.type === 'candidate-pair' && row.nominated && row.state === 'succeeded');
    const capacity = pair?.availableOutgoingBitrate;
    const rtt = pair?.currentRoundTripTime;
    const video = reports.filter(row => row.type === 'outbound-rtp' && (row.kind || row.mediaType) === 'video' && row.active !== false);
    const cpuLimited = video.some(row => row.qualityLimitationReason === 'cpu');
    const bandwidthLimited = video.some(row => row.qualityLimitationReason === 'bandwidth');
    const remoteVideo = profiles === guestVideoProfiles ? reports.filter(row =>
        row.type === 'remote-inbound-rtp' && (row.kind || row.mediaType) === 'video') : [];
    const packetLoss = remoteVideo.some(row => row.fractionLost > 0.08);
    const healthyFeedback = remoteVideo.some(row => row.roundTripTime > 0 && row.roundTripTime < 0.2 &&
        row.fractionLost >= 0 && row.fractionLost < 0.02);
    const audioJitter = reports.some(row => row.type === 'remote-inbound-rtp' && (row.kind || row.mediaType) === 'audio' && row.jitter > 0.06);
    const minimum = peerCount >= 4 ? 2 : peerCount > 1 ? 1 : 0;
    const level = Math.max(state.level, minimum);
    const congested = cpuLimited || bandwidthLimited || packetLoss || audioJitter || rtt > 0.4 ||
        (Number.isFinite(capacity) && capacity < profiles[level].maxBitrate + 100000);
    if (congested) return { level: Math.min(2, level + 1), goodSamples: 0 };
    if (level === minimum || rtt > 0.25 || (Number.isFinite(capacity)
        ? capacity < profiles[level - 1].maxBitrate * 1.3 + 100000 : !healthyFeedback)) {
        return { level, goodSamples: 0 };
    }
    return state.goodSamples >= 2 ? { level: level - 1, goodSamples: 0 } : { level, goodSamples: state.goodSamples + 1 };
}

export async function applyCallQuality(pc, level, screenTrack, profiles = videoProfiles) {
    await Promise.allSettled(pc.getSenders().map(async sender => {
        if (!sender.track) return;
        const parameters = sender.getParameters();
        const encoding = parameters.encodings?.[0];
        if (!encoding) return;
        const profile = sender.track.kind === 'audio' ? { maxBitrate: 64000 } : { ...profiles[level] };
        if (screenTrack && sender.track === screenTrack) {
            profile.maxFramerate = Math.min(profile.maxFramerate, 15);
            profile.scaleResolutionDownBy = Math.min(profile.scaleResolutionDownBy, 1.5);
        }
        if (Object.entries(profile).every(([key, value]) => encoding[key] === value)) return;
        Object.assign(encoding, profile);
        await sender.setParameters(parameters);
    }));
}
