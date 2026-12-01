import { saveEncryptedSnapMedia, deleteEncryptedSnapMedia, openEncryptedSnapWriter } from './snapMediaStore';
import { MAX_SNAP_VIDEO_BYTES, snapCiphertextSize } from './snapChunkCrypto';
import { requireLargeSnapPlayback } from './snapPlayback';

const MAX_CIPHERTEXT_SIZE = 100 * 1024 * 1024;
const ACK_STEP = 1024 ** 2;
const CREDIT_WINDOW = 8 * ACK_STEP;
const CHUNK_SIZE = 64 * 1024;
const SEND_BUFFER_HIGH = 2 * 1024 * 1024;
const SEND_BUFFER_LOW = 512 * 1024;
const TRANSFER_IDLE_TIMEOUT = 120000;
const STUN_URL = import.meta.env.VITE_STUN_URL || 'stun:stun.l.google.com:19302';

const createPeer = () => new RTCPeerConnection({
    // STUN is used only to discover a direct network path. There is no TURN
    // relay, media server, or cloud upload fallback: file bytes stay peer-to-peer.
    iceServers: [{ urls: STUN_URL }],
});

const waitForIce = peer => new Promise((resolve, reject) => {
    if (peer.iceGatheringState === 'complete') return resolve();
    const timer = setTimeout(() => reject(new Error('Could not establish a direct connection. Try again on a different network.')), 12000);
    const check = () => {
        if (peer.iceGatheringState !== 'complete') return;
        clearTimeout(timer);
        peer.removeEventListener('icegatheringstatechange', check);
        resolve();
    };
    peer.addEventListener('icegatheringstatechange', check);
});

const waitForChannelOpen = channel => new Promise((resolve, reject) => {
    if (channel.readyState === 'open') return resolve();
    const timer = setTimeout(() => reject(new Error('The other person is offline or a direct connection could not be made.')), 45000);
    channel.onopen = () => { clearTimeout(timer); resolve(); };
    channel.onerror = () => { clearTimeout(timer); reject(new Error('Direct video connection failed.')) };
    channel.onclose = () => { clearTimeout(timer); reject(new Error('Direct video connection closed.')) };
});

const waitForDrain = channel => new Promise((resolve, reject) => {
    if (channel.readyState === 'closed' || channel.readyState === 'closing') {
        reject(new Error('Direct video connection closed.'));
        return;
    }
    if (channel.bufferedAmount <= SEND_BUFFER_HIGH) return resolve();
    channel.bufferedAmountLowThreshold = SEND_BUFFER_LOW;
    const cleanup = () => {
        clearTimeout(timer);
        channel.removeEventListener('bufferedamountlow', drained);
        channel.removeEventListener('close', failed);
        channel.removeEventListener('error', failed);
    };
    const drained = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(new Error('Direct video connection was interrupted.')); };
    const timer = setTimeout(failed, TRANSFER_IDLE_TIMEOUT);
    channel.addEventListener('bufferedamountlow', drained);
    channel.addEventListener('close', failed);
    channel.addEventListener('error', failed);
    if (channel.bufferedAmount <= SEND_BUFFER_LOW) drained();
});

const waitForCompletion = (completionPromise, channel) => new Promise((resolve, reject) => {
    const finish = (callback, value) => {
        clearTimeout(timer);
        channel.removeEventListener?.('close', failed);
        channel.removeEventListener?.('error', failed);
        callback(value);
    };
    const failed = () => finish(reject, new Error('The other person did not finish receiving the video.'));
    const timer = setTimeout(failed, 30000);
    channel.addEventListener?.('close', failed);
    channel.addEventListener?.('error', failed);
    completionPromise.then(result => finish(resolve, result));
});

const socketRequest = (socket, event, payload) => new Promise((resolve, reject) => {
    if (!socket?.connected) return reject(new Error('Chat connection is offline.'));
    socket.emit(event, payload, result => result?.ok
        ? resolve(result)
        : reject(new Error(result?.error || 'Could not start direct video transfer.')));
});

const waitForAnswer = (socket, transferId, timeoutMs = 15000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('snap_transfer_answer', onAnswer); reject(new Error('The other person did not accept the direct connection.')); }, timeoutMs);
    const onAnswer = payload => {
        if (payload?.transferId !== transferId) return;
        clearTimeout(timer);
        socket.off('snap_transfer_answer', onAnswer);
        resolve(payload.answer);
    };
    socket.on('snap_transfer_answer', onAnswer);
});

function isValidSnapSize(size, descriptor) {
    if (!Number.isSafeInteger(size) || size < 1) return false;
    if (descriptor?.v !== 2) return size <= MAX_CIPHERTEXT_SIZE;
    return Number.isSafeInteger(descriptor.size) && descriptor.size > 0
        && descriptor.size <= MAX_SNAP_VIDEO_BYTES && size === snapCiphertextSize(descriptor.size);
}

export const sendSnapVideoDirect = async ({ socket, chatId, toUserId, transferId, ciphertext, descriptor, file, onProgress }) => {
    if (!(ciphertext instanceof Blob) || !isValidSnapSize(ciphertext.size, descriptor)) throw new Error('Invalid direct Snap video size.');
    const large = descriptor?.v === 2;
    if (!file?.type?.startsWith('video/')) throw new Error('Direct Snap transfer supports video files only.');
    const peer = createPeer();
    const channel = peer.createDataChannel('snap-video', { ordered: true });
    channel.binaryType = 'arraybuffer';
    let transferComplete = false;
    try {
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        await waitForIce(peer);
        const answerPromise = waitForAnswer(socket, transferId);
        const [answer] = await Promise.all([answerPromise, socketRequest(socket, 'snap_transfer_offer', {
            chatId, toUserId, transferId, offer: peer.localDescription,
            file: { size: ciphertext.size, mime: file.type, name: String(file.name || 'snap-video').slice(0, 160) },
            descriptor: { ...descriptor, url: `p2p://${transferId}` },
        })]);
        await peer.setRemoteDescription(answer);
        await waitForChannelOpen(channel);
        if (!large) await saveEncryptedSnapMedia(transferId, ciphertext, { chatId, kind: 'video' });
        let acknowledged = 0;
        let onCredit;
        const completionPromise = new Promise(resolve => {
            channel.onmessage = event => {
                if (typeof event.data !== 'string') return;
                let result;
                try { result = JSON.parse(event.data); } catch { return; }
                if (result.transferId !== transferId) return;
                if (result.kind === 'complete') resolve(result);
                if (large && result.kind === 'progress' && Number.isSafeInteger(result.size)
                        && result.size > acknowledged && result.size <= ciphertext.size) {
                    acknowledged = result.size;
                    onCredit?.();
                }
            };
        });
        channel.send(JSON.stringify({ kind: 'file', transferId, size: ciphertext.size }));
        const negotiatedLimit = peer.sctp?.maxMessageSize;
        const chunkSize = negotiatedLimit > 0 ? Math.min(CHUNK_SIZE, negotiatedLimit) : 32 * 1024;
        let lastProgress = -1;
        for (let offset = 0; offset < ciphertext.size; offset += chunkSize) {
            while (large && offset - acknowledged >= CREDIT_WINDOW) {
                await waitForCompletion(new Promise(resolve => { onCredit = resolve; }), channel);
                onCredit = undefined;
            }
            await waitForDrain(channel);
            const end = Math.min(offset + chunkSize, ciphertext.size);
            channel.send(await ciphertext.slice(offset, end).arrayBuffer());
            const progress = Math.min(99, Math.floor(end / ciphertext.size * 100));
            if (progress !== lastProgress) {
                lastProgress = progress;
                onProgress?.(progress);
            }
        }
        const completion = await waitForCompletion(completionPromise, channel);
        if (completion.size !== ciphertext.size) throw new Error('Direct video transfer did not finish correctly.');
        transferComplete = true;
        onProgress?.(100);
    } finally {
        channel.close();
        peer.close();
        if (!transferComplete) await deleteEncryptedSnapMedia(transferId).catch(() => {});
    }
};

export const receiveSnapVideoDirect = async ({ socket, payload, onProgress }) => {
    const { chatId, transferId, fromUserId, offer, file, descriptor } = payload || {};
    if (!chatId || !transferId || !fromUserId || !file || !isValidSnapSize(file.size, descriptor)
            || !file?.mime?.startsWith('video/') || descriptor?.url !== `p2p://${transferId}`) {
        throw new Error('Invalid direct Snap transfer request.');
    }
    const large = descriptor?.v === 2;
    const peer = createPeer();
    let writer;
    let writes = Promise.resolve();
    let transferComplete = false;
    let aborted = false;
    let timer;
    try {
        if (large) await requireLargeSnapPlayback();
        writer = await openEncryptedSnapWriter(transferId, { chatId, kind: 'video' }, large ? file.size : 0);
        if (large && !writer) {
            throw new Error('This browser cannot receive large Snap videos.');
        }
        const incomingChannel = new Promise((resolve, reject) => {
            peer.ondatachannel = event => resolve(event.channel);
            peer.onerror = () => reject(new Error('Direct video connection failed.'));
        });
        await peer.setRemoteDescription(offer);
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        await waitForIce(peer);
        await socketRequest(socket, 'snap_transfer_answer', {
            chatId, toUserId: fromUserId, transferId, answer: peer.localDescription,
        });
        return await new Promise((resolve, reject) => {
            const idleError = () => reject(new Error('Direct Snap video transfer timed out.'));
            const keepAlive = () => {
                clearTimeout(timer);
                timer = setTimeout(idleError, TRANSFER_IDLE_TIMEOUT);
            };
            keepAlive();
            let hasMetadata = false;
            let receivedSize = 0;
            let acknowledged = 0;
            let lastProgress = -1;
            const chunks = [];
            incomingChannel.then(channel => {
                channel.binaryType = 'arraybuffer';
                channel.onmessage = message => {
                    if (typeof message.data === 'string') {
                        let control;
                        try { control = JSON.parse(message.data); } catch { return; }
                        if (control.kind === 'file' && control.size === file.size) hasMetadata = true;
                        return;
                    }
                    if (!hasMetadata || !(message.data instanceof ArrayBuffer) || message.data.byteLength === 0) {
                        reject(new Error('Invalid direct video chunk.'));
                        return;
                    }
                    const chunk = message.data;
                    receivedSize += chunk.byteLength;
                    if (receivedSize > file.size) { reject(new Error('Direct video size exceeded its limit.')); return; }
                    keepAlive();
                    const sizeAfterChunk = receivedSize;
                    writes = writes.then(async () => {
                        if (aborted) return;
                        if (writer) await writer.write(chunk);
                        else chunks.push(chunk);
                        if (large && sizeAfterChunk - acknowledged >= ACK_STEP) {
                            acknowledged = sizeAfterChunk;
                            channel.send(JSON.stringify({ kind: 'progress', transferId, size: acknowledged }));
                        }
                        const progress = Math.min(99, Math.floor(sizeAfterChunk / file.size * 100));
                        if (progress !== lastProgress) {
                            lastProgress = progress;
                            onProgress?.(progress);
                        }
                        if (sizeAfterChunk === file.size) {
                            if (writer) await writer.finish();
                            else await saveEncryptedSnapMedia(transferId, new Blob(chunks, { type: 'application/octet-stream' }), { chatId, kind: 'video' });
                            if (aborted) return;
                            channel.send(JSON.stringify({ kind: 'complete', transferId, size: file.size }));
                            transferComplete = true;
                            onProgress?.(100);
                            resolve({ transferId, descriptor });
                        }
                    });
                    writes.catch(reject);
                };
                channel.onerror = () => reject(new Error('Direct video connection failed.'));
                channel.onclose = () => {
                    if (!transferComplete) reject(new Error('Direct video connection closed.'));
                };
            }).catch(reject);
            peer.onconnectionstatechange = () => {
                if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
                    reject(new Error('Direct video connection was interrupted.'));
                }
            };
        });
    } finally {
        aborted = !transferComplete;
        clearTimeout(timer);
        peer.close();
        if (aborted) {
            await writes.catch(() => {});
            if (writer) await writer.discard();
            await deleteEncryptedSnapMedia(transferId).catch(() => {});
        }
    }
};
