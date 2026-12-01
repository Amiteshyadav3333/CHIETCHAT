export const MAX_SNAP_VIDEO_BYTES = 15 * 1024 ** 3;
export const SNAP_CRYPTO_CHUNK_BYTES = 1024 ** 2;
export const SNAP_TAG_BYTES = 16;

export const snapCiphertextSize = size => size + Math.ceil(size / SNAP_CRYPTO_CHUNK_BYTES) * SNAP_TAG_BYTES;

export function snapChunkIv(prefix, index) {
    const iv = new Uint8Array(12);
    iv.set(prefix);
    new DataView(iv.buffer).setUint32(8, index);
    return iv;
}

export function snapChunkParameters(prefix, index, size) {
    const additionalData = new ArrayBuffer(8);
    new DataView(additionalData).setBigUint64(0, BigInt(size));
    return { name: 'AES-GCM', iv: snapChunkIv(prefix, index), additionalData };
}

export async function encryptSnapVideoChunks(file, key, prefix, writer, onProgress) {
    let index = 0;
    for (let offset = 0; offset < file.size; offset += SNAP_CRYPTO_CHUNK_BYTES) {
        const end = Math.min(file.size, offset + SNAP_CRYPTO_CHUNK_BYTES);
        const block = await file.slice(offset, end).arrayBuffer();
        const ciphertext = await crypto.subtle.encrypt(snapChunkParameters(prefix, index++, file.size), key, block);
        await writer.write(ciphertext);
        onProgress?.(end, file.size);
    }
}
