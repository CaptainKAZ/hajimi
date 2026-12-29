// SPDX-License-Identifier: Apache-2.0
// Appended to the VS Code webview service worker before manifest generation.
(() => {
  const hashes = __PLOTTER_HASHES__;
  const assets = new URL('../../../../../../../extensions/serial-plotter-vscode/media/plotter/assets/', self.registration.scope);
  self.addEventListener('fetch', event => {
    const req = event.request;
    if (req.method !== 'GET' || req.headers.has('range')) return;
    const url = new URL(req.url);
    if (url.origin !== assets.origin || !url.pathname.startsWith(assets.pathname)) return;
    const name = url.pathname.slice(assets.pathname.length);
    if (!Object.hasOwn(hashes, name)) return;
    event.respondWith((async () => {
      try {
        const key = new URL(name, assets);
        for (const cacheName of (await caches.keys()).reverse()) {
          if (!cacheName.startsWith('hajimi-ide-offline-')) continue;
          const hit = await caches.match(key, { cacheName });
          if (!hit?.ok) continue;
          const digest = await crypto.subtle.digest('SHA-256', await hit.clone().arrayBuffer());
          const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
          if (hex === hashes[name]) return hit;
        }
      } catch {
        // Storage may be disabled. Keep the normal online path available.
      }
      return fetch(req);
    })());
  });
})();
