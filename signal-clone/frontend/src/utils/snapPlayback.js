import { getEncryptedSnapMedia } from './snapMediaStore';
import { MAX_SNAP_VIDEO_BYTES, snapCiphertextSize } from './snapChunkCrypto';

const playbacks = new Map();

if (globalThis.navigator?.serviceWorker) {
    navigator.serviceWorker.addEventListener('message', async event => {
        if (event.data?.kind !== 'ducor-snap-playback' || !event.ports?.[0]) return;
        const port = event.ports[0];
        const entry = playbacks.get(event.data.id);
        try {
            if (!entry) throw new Error('Snap playback is unavailable.');
            const file = await getEncryptedSnapMedia(entry.transferId);
            if (file.size !== snapCiphertextSize(entry.size)) throw new Error('Invalid Snap storage size.');
            port.postMessage({ ...entry, file });
        } catch {
            playbacks.delete(event.data.id);
            port.postMessage(null);
        } finally {
            port.close();
        }
    });
}

export function requireLargeSnapPlayback() {
    const worker = globalThis.navigator?.serviceWorker?.controller;
    if (!worker) return Promise.reject(new Error('Reload Ducor to enable large Snap video playback.'));
    return new Promise((resolve, reject) => {
        const channel = new MessageChannel();
        const finish = supported => {
            clearTimeout(timer);
            channel.port1.close();
            if (supported) resolve();
            else reject(new Error('Reload Ducor to update large Snap video playback.'));
        };
        const timer = setTimeout(() => finish(false), 2000);
        channel.port1.onmessage = event => finish(event.data?.version === 2);
        try {
            worker.postMessage({ kind: 'ducor-snap-capabilities' }, [channel.port2]);
        } catch {
            finish(false);
        }
    });
}

export function createSnapPlaybackUrl(descriptor, key, prefix) {
    if (!navigator.serviceWorker?.controller) throw new Error('Reload Ducor to play this large Snap video.');
    if (!Number.isSafeInteger(descriptor.size) || descriptor.size < 1 || descriptor.size > MAX_SNAP_VIDEO_BYTES
            || prefix.length !== 8 || !/^video\/[a-z0-9.+-]+$/i.test(descriptor.mime)) throw new Error('Invalid Snap video.');
    if (playbacks.size >= 256) playbacks.delete(playbacks.keys().next().value);
    const id = crypto.randomUUID();
    playbacks.set(id, {
        transferId: descriptor.url.slice(6), key, prefix, size: descriptor.size, mime: descriptor.mime,
    });
    return `/snap-playback/${id}`;
}
