const SHELL_CACHE = 'cheetchat-shell-v8';

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(SHELL_CACHE)
            .then(cache => cache.addAll(['/', '/index.html']))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(key => key !== SHELL_CACHE).map(key => caches.delete(key))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('message', event => {
    if (event.data?.kind !== 'ducor-snap-capabilities' || !event.ports?.[0]) return;
    event.ports[0].postMessage({ version: 2 });
    event.ports[0].close();
});

const SNAP_PLAYBACK_CHUNK = 1024 ** 2;

async function getSnapPlayback(clientId, id) {
    const client = await self.clients.get(clientId);
    if (!client) return null;
    return new Promise(resolve => {
        const channel = new MessageChannel();
        const done = value => {
            clearTimeout(timer);
            channel.port1.close();
            resolve(value);
        };
        const timer = setTimeout(() => done(null), 5000);
        channel.port1.onmessage = event => done(event.data);
        client.postMessage({ kind: 'ducor-snap-playback', id }, [channel.port2]);
    });
}

function parseSnapRange(header, size) {
    if (!header) return { start: 0, end: size - 1 };
    const match = /^bytes=(\d*)-(\d*)$/.exec(header);
    if (!match || (!match[1] && !match[2])) return null;
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end && start < size
        ? { start, end } : null;
}

async function streamSnapPlayback(event, id) {
    const snap = await getSnapPlayback(event.clientId, id);
    if (!snap) return new Response(null, { status: 404 });
    const rangeHeader = event.request.headers.get('Range');
    const range = parseSnapRange(rangeHeader, snap.size);
    if (!range) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${snap.size}` } });

    const { start, end } = range;
    let offset = start;
    const stream = new ReadableStream({
        async pull(controller) {
            const index = Math.floor(offset / SNAP_PLAYBACK_CHUNK);
            const plainOffset = index * SNAP_PLAYBACK_CHUNK;
            const plainSize = Math.min(SNAP_PLAYBACK_CHUNK, snap.size - plainOffset);
            const cipherOffset = index * (SNAP_PLAYBACK_CHUNK + 16);
            const cipher = await snap.file.slice(cipherOffset, cipherOffset + plainSize + 16).arrayBuffer();
            const iv = new Uint8Array(12);
            iv.set(snap.prefix);
            new DataView(iv.buffer).setUint32(8, index);
            const additionalData = new ArrayBuffer(8);
            new DataView(additionalData).setBigUint64(0, BigInt(snap.size));
            const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, snap.key, cipher);
            const next = Math.min(end + 1, plainOffset + plainSize);
            controller.enqueue(new Uint8Array(plain, offset - plainOffset, next - offset));
            offset = next;
            if (offset > end) controller.close();
        },
    });
    const headers = {
        'Content-Type': snap.mime,
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    };
    if (rangeHeader) headers['Content-Range'] = `bytes ${start}-${end}/${snap.size}`;
    return new Response(stream, { status: rangeHeader ? 206 : 200, headers });
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) {
        return;
    }

    if (/^\/snap-playback\/[a-f0-9-]{36}$/.test(url.pathname)) {
        event.respondWith(streamSnapPlayback(event, url.pathname.split('/').pop()));
        return;
    }

    if (request.mode === 'navigate') {
        event.respondWith(
            fetch(request).then(response => {
                    if (response.ok) {
                        const cacheCopy = response.clone();
                        caches.open(SHELL_CACHE)
                            .then(cache => cache.put('/index.html', cacheCopy))
                            .catch(() => {});
                    }
                    return response;
                }).catch(() => caches.match('/index.html'))
        );
        return;
    }

    if (url.pathname.startsWith('/assets/')) {
        event.respondWith(
            caches.match(request).then(cached => cached || fetch(request).then(response => {
                if (response.ok) {
                    const cacheCopy = response.clone();
                    caches.open(SHELL_CACHE)
                        .then(cache => cache.put(request, cacheCopy))
                        .catch(() => {});
                }
                return response;
            }).catch(() => caches.match(request)))
        );
    }
});

self.addEventListener('push', (event) => {
    let payload = {};
    try { payload = event.data?.json() || {}; } catch { payload = { body: event.data?.text() || 'New activity' }; }
    event.waitUntil(self.registration.showNotification(payload.title || 'Ducor', {
        body: payload.body || 'New activity',
        icon: payload.icon || '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        data: { url: payload.url || '/' },
        tag: payload.tag || 'cheetchat-activity',
        renotify: true,
    }));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const requestedPath = event.notification.data?.url || '/';
    const safePath = typeof requestedPath === 'string' && requestedPath.startsWith('/') && !requestedPath.startsWith('//') && !requestedPath.includes('\\')
        ? requestedPath : '/';
    const target = new URL(safePath, self.location.origin).href;
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
        for (const client of clients) {
            if ('focus' in client) {
                client.navigate(target);
                return client.focus();
            }
        }
        return self.clients.openWindow ? self.clients.openWindow(target) : undefined;
    }));
});
