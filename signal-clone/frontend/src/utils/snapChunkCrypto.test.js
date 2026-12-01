import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { encryptSnapVideoChunks, SNAP_CRYPTO_CHUNK_BYTES, snapCiphertextSize } from './snapChunkCrypto';

it('encrypts chunks without a whole-file read and streams a seek across chunk boundaries', async () => {
    const size = SNAP_CRYPTO_CHUNK_BYTES + 3;
    const input = new Uint8Array(size);
    input.set([1, 2, 3, 4, 5], SNAP_CRYPTO_CHUNK_BYTES - 2);
    const file = new Blob([input], { type: 'video/webm' });
    const noWholeRead = vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('whole file read'));
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const prefix = crypto.getRandomValues(new Uint8Array(8));
    const blocks = [];
    await encryptSnapVideoChunks(file, key, prefix, { write: async chunk => { blocks.push(chunk); } });
    expect(noWholeRead).not.toHaveBeenCalled();
    const encrypted = new Blob(blocks);
    expect(encrypted.size).toBe(snapCiphertextSize(size));

    const handlers = new Map();
    const origin = 'https://staging.example.test';
    const worker = {
        location: { origin },
        addEventListener: (event, handler) => handlers.set(event, handler),
        clients: {
            get: async () => ({
                postMessage: (_request, [port]) => {
                    port.postMessage({ file: encrypted, size, key, prefix, mime: 'video/webm' });
                    port.close();
                },
            }),
        },
    };
    runInNewContext(readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), {
        self: worker, URL, MessageChannel, ReadableStream, Response, crypto, setTimeout, clearTimeout,
    });

    const id = crypto.randomUUID();
    let responsePromise;
    handlers.get('fetch')({
        request: new Request(`${origin}/snap-playback/${id}`, {
            headers: { Range: `bytes=${SNAP_CRYPTO_CHUNK_BYTES - 2}-` },
        }),
        clientId: 'test-client',
        respondWith: value => { responsePromise = value; },
    });
    const response = await responsePromise;
    expect(response.status).toBe(206);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3, 4, 5]);
});
