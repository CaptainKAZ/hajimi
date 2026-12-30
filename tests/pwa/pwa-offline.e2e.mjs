// SPDX-License-Identifier: Apache-2.0
// Real browser + real Service Worker + real CacheStorage/IndexedDB end-to-end tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { startPwaFixture } from './pwa-fixture-server.mjs';

let browser;

before(async () => {
  const bundled =
    process.platform === 'win32'
      ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
      : '';
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (bundled && fs.existsSync(bundled) ? bundled : undefined);
  browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ['--no-sandbox'],
  });
});

after(async () => {
  if (browser) await browser.close();
});

async function waitForController(page) {
  await page.waitForFunction(
    () => Boolean(navigator.serviceWorker && navigator.serviceWorker.controller),
    undefined,
    { timeout: 15_000 }
  );
  await page.waitForFunction(
    async () => {
      const registration = await navigator.serviceWorker.getRegistration('./');
      return Boolean(registration && registration.active && registration.active.state === 'activated');
    },
    undefined,
    { timeout: 15_000 }
  );
}

async function openFixture(fixture, existingContext) {
  const context = existingContext || (await browser.newContext());
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await page.goto(fixture.origin + '/');
  await waitForController(page);
  return { context, page, pageErrors };
}

async function requestPrecache(page, options = {}) {
  return page.evaluate(async (opts) => {
    const id = 'e2e-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const events = [];
    return await new Promise((resolve) => {
      const channel = new BroadcastChannel('hajimi-hw-bridge');
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          channel.close();
        } catch (_) {}
        resolve(value);
      };
      const timer = setTimeout(
        () => finish({ timedOut: true, result: null, events }),
        opts.hardTimeoutMs || 20_000
      );
      channel.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.id !== id) return;
        if (msg.type === 'host.pwaPrecacheProgress') {
          events.push({
            done: msg.done,
            total: msg.total,
            cached: msg.cached,
            failed: msg.failed,
            reused: msg.reused,
            downloaded: msg.downloaded,
            retrying: msg.retrying,
            finished: msg.finished,
          });
        } else if (msg.type === 'host.pwaPrecacheResult') {
          finish({ timedOut: false, result: msg, events });
        }
      };
      channel.postMessage({
        type: 'host.pwaPrecache',
        id,
        force: Boolean(opts.force),
        includeFullSdk: opts.includeFullSdk !== false,
        timeoutMs: opts.timeoutMs || 12_000,
      });
    });
  }, options);
}

async function requestPwaStatus(page, includeFullSdk = true) {
  return page.evaluate(async (fullSdk) => {
    const id = 'status-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    return await new Promise((resolve) => {
      const channel = new BroadcastChannel('hajimi-hw-bridge');
      const timer = setTimeout(() => {
        channel.close();
        resolve({ timedOut: true });
      }, 5000);
      channel.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.id !== id || msg.type !== 'host.pwaStatusResult') return;
        clearTimeout(timer);
        channel.close();
        resolve(msg);
      };
      channel.postMessage({ type: 'host.pwaStatus', id, includeFullSdk: fullSdk });
    });
  }, includeFullSdk);
}

async function snapshotCache(page) {
  return page.evaluate(async () => {
    const keys = await caches.keys();
    const entries = {};
    for (const key of keys) {
      const cache = await caches.open(key);
      entries[key] = (await cache.keys()).map((req) => new URL(req.url).pathname + new URL(req.url).search);
    }
    const record = await new Promise((resolve) => {
      const open = indexedDB.open('hajimi-pwa-cache-jobs', 1);
      open.onerror = () => resolve(null);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains('jobs')) {
          open.result.createObjectStore('jobs', { keyPath: 'cacheName' });
        }
      };
      open.onsuccess = () => {
        try {
          const request = open.result.transaction('jobs', 'readonly').objectStore('jobs').getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      };
    });
    return { keys, entries, records: record || [] };
  });
}

test('seed integrity retry bypasses stale PWA bytes and supports offline reuse', async () => {
  const fixture = await startPwaFixture();
  const { context, page } = await openFixture(fixture);
  const path = '/assets/west-wasm/seed-dm_mc02.json.gz';
  fixture.state.assets.set('west-wasm/seed-dm_mc02.json.gz', Buffer.from('fresh'));
  fixture.state.assets.set('fetch-seed.js', fs.readFileSync(new URL('../../sdk/wasm/runtime/fetch-seed.js', import.meta.url)));
  try {
    await page.evaluate(async ({ name, path }) => {
      const { fetchSeed } = await import('/assets/fetch-seed.js');
      const cache = await caches.open(name);
      await cache.put(path, new Response('old'));
      window.readSeed = async expected => {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(expected));
        const seedHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
        let retries = 0;
        const bytes = await fetchSeed(new URL(path, location.href), { seedHash, progress: () => retries++ });
        return [new TextDecoder().decode(bytes), retries];
      };
    }, { name: fixture.makeManifest(fixture.state.version).pwaCacheName, path });
    assert.deepEqual(await page.evaluate(() => window.readSeed('old')), ['old', 0]);
    assert.deepEqual(await page.evaluate(() => window.readSeed('fresh')), ['fresh', 1]);
    assert.equal(fixture.count(path), 1);
    await context.setOffline(true);
    assert.deepEqual(await page.evaluate(() => window.readSeed('fresh')), ['fresh', 0]);
    await context.setOffline(false);
    await assert.rejects(page.evaluate(() => window.readSeed('missing')), /SHA-256 mismatch after reload/);
    assert.equal(fixture.count(path), 2);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('partial failure is resumable after reload and only missing URLs hit the network again', { timeout: 40_000 }, async () => {
  const fixture = await startPwaFixture();
  const { context, page, pageErrors } = await openFixture(fixture);
  try {
    const manifest = fixture.makeManifest(fixture.state.version);
    const cacheName = manifest.pwaCacheName;
    const failedUrl = '/assets/payload/fail.bin';
    const stableUrls = ['/assets/payload/data-a.bin', '/assets/payload/data-b.bin', '/assets/payload/data-c.bin'];
    await page.evaluate(async (name) => {
      const old = await caches.open('hajimi-ide-offline-stale-e2e');
      await old.put('/legacy-entry', new Response('legacy'));
    }, cacheName);

    fixture.resetRequests();
    fixture.state.failures.set(failedUrl, 2); // fixture worker: maxAttempts=2, so both attempts fail
    const first = await requestPrecache(page);
    assert.equal(first.timedOut, false);
    assert.equal(first.result.ok, false);
    assert.equal(first.result.failed, 1);
    assert.equal(first.result.errorCode, 'PRECACHE_PARTIAL');
    assert.match(first.result.error, /1 项离线资源下载失败/);
    assert.equal(first.result.failedItems.length, 1);
    assert.match(first.result.failedItems[0].url, /\/assets\/payload\/fail\.bin$/);
    assert.match(first.result.failedItems[0].reason, /HTTP 503/);
    assert.equal(first.result.failedItems[0].attempts, 2);
    assert.equal(fixture.count(failedUrl), 2);
    for (const path of stableUrls) assert.equal(fixture.count(path), 1, path);

    let snap = await snapshotCache(page);
    assert.ok(snap.entries[cacheName].includes('/assets/payload/data-a.bin'));
    assert.ok(!snap.entries[cacheName].includes(failedUrl));
    assert.ok(snap.entries['hajimi-ide-offline-stale-e2e'], 'partial run must keep old generation');
    const partialRecord = snap.records.find((record) => record.cacheName === cacheName);
    assert.equal(partialRecord.status, 'partial');
    assert.equal(partialRecord.failed, 1);
    assert.equal(partialRecord.failedItems[0].url, new URL(failedUrl, fixture.origin).href);

    const payloadRequestsBeforeReload = fixture.state.requests.filter((item) => item.path.startsWith('/assets/payload/')).length;
    await page.reload();
    await waitForController(page);
    snap = await snapshotCache(page);
    assert.ok(snap.entries[cacheName].includes('/assets/payload/data-a.bin'));
    assert.equal(
      fixture.state.requests.filter((item) => item.path.startsWith('/assets/payload/')).length,
      payloadRequestsBeforeReload,
      'reload must not redownload payloads'
    );

    fixture.resetRequests();
    const second = await requestPrecache(page);
    assert.equal(second.timedOut, false);
    assert.equal(second.result.ok, true, JSON.stringify(second.result));
    assert.equal(second.result.failed, 0);
    assert.equal(second.result.total, manifest.precacheTargetCount);
    assert.equal(second.result.downloaded, 1);
    assert.equal(second.result.reused, manifest.precacheTargetCount - 1);
    assert.equal(second.result.failedItems.length, 0);
    assert.equal(fixture.count(failedUrl), 1, 'retry downloads only the missing file');
    for (const path of stableUrls) assert.equal(fixture.count(path), 0, path + ' must come from cache');
    assert.ok(second.events.some((event) => event.reused > 0), 'progress reports cache reuse');

    snap = await snapshotCache(page);
    assert.ok(snap.keys.includes(cacheName));
    assert.ok(snap.entries['hajimi-ide-offline-stale-e2e'], 'a different window may still need the previous generation');
    const record = snap.records.find((item) => item.cacheName === cacheName);
    assert.equal(record.status, 'complete');
    assert.equal(record.failed, 0);
    assert.equal(record.downloaded, 1);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('two windows and duplicate BroadcastChannel requests share one cache job', { timeout: 40_000 }, async () => {
  const fixture = await startPwaFixture();
  const a = await openFixture(fixture);
  let b;
  try {
    b = await openFixture(fixture, a.context);
    await a.page.bringToFront();
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const rel of ['data-a.bin', 'data-b.bin', 'data-c.bin']) {
      fixture.state.delays.set('/assets/payload/' + rel, 80);
    }
    fixture.resetRequests();
    const [first, second] = await Promise.all([
      requestPrecache(a.page, { timeoutMs: 15_000 }),
      requestPrecache(b.page, { timeoutMs: 15_000 }),
    ]);
    assert.equal(first.timedOut, false);
    assert.equal(second.timedOut, false);
    assert.equal(first.result.ok, true, JSON.stringify(first.result));
    assert.equal(second.result.ok, true, JSON.stringify(second.result));
    assert.ok(first.result.jobId);
    assert.equal(first.result.jobId, second.result.jobId, 'both callers observe the same owner job');
    assert.equal(first.result.cacheName, second.result.cacheName);
    for (const rel of ['data-a.bin', 'data-b.bin', 'data-c.bin', 'fail.bin', 'hang.bin', 'full-sdk.bin']) {
      assert.equal(fixture.count('/assets/payload/' + rel), 1, rel + ' must be fetched once');
    }
    for (const rel of ['out/app.js', 'out/app.css']) assert.equal(fixture.count('/' + rel), 1, rel);
    assert.deepEqual(a.pageErrors, []);
    assert.deepEqual(b.pageErrors, []);
  } finally {
    await a.context.close();
    await fixture.close();
  }
});

test('per-URL timeout aborts a hung download, retries it, and does not stall other files', { timeout: 30_000 }, async () => {
  const fixture = await startPwaFixture({
    precacheConfig: { concurrency: 2, maxAttempts: 2, itemTimeoutMs: 160, retryBaseDelayMs: 20 },
  });
  const { context, page } = await openFixture(fixture);
  try {
    fixture.state.hangs.add('/assets/payload/hang.bin');
    fixture.resetRequests();
    const started = Date.now();
    const run = await requestPrecache(page, { timeoutMs: 10_000 });
    const elapsed = Date.now() - started;
    assert.equal(run.timedOut, false);
    assert.ok(elapsed < 8_000, 'one hung request must not consume the 240s outer watchdog');
    assert.equal(run.result.ok, false);
    assert.equal(run.result.failed, 1);
    assert.equal(run.result.failedItems[0].attempts, 2);
    assert.match(run.result.failedItems[0].reason, /timeout after 160ms/);
    assert.ok(run.result.downloaded >= 6, 'other files still finish while one worker slot is hung');
    for (const rel of ['data-a.bin', 'data-b.bin', 'data-c.bin', 'fail.bin', 'full-sdk.bin']) {
      assert.equal(fixture.count('/assets/payload/' + rel), 1, rel);
    }
    const snap = await snapshotCache(page);
    const entries = snap.entries[run.result.cacheName];
    assert.ok(!entries.includes('/assets/payload/hang.bin'));
    assert.ok(entries.includes('/assets/payload/full-sdk.bin'));
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('a stale service worker refuses a newer manifest generation instead of filling the wrong cache bucket', { timeout: 35_000 }, async () => {
  const fixture = await startPwaFixture();
  const { context, page } = await openFixture(fixture);
  try {
    const oldManifest = fixture.makeManifest(fixture.state.version);
    fixture.state.manifestOverride = fixture.makeManifest('e2e-v2-000000000002');
    fixture.resetRequests();
    const run = await requestPrecache(page);
    assert.equal(run.timedOut, false);
    assert.equal(run.result.ok, false);
    assert.equal(run.result.errorCode, 'CACHE_GENERATION_MISMATCH');
    assert.match(run.result.error, /清单版本.*不一致/);
    const snap = await snapshotCache(page);
    assert.deepEqual(Object.keys(snap.entries), [oldManifest.pwaCacheName]);
    assert.ok(!snap.keys.includes(fixture.state.manifestOverride.pwaCacheName));
    for (const rel of ['data-a.bin', 'data-b.bin', 'fail.bin']) {
      assert.equal(fixture.count('/assets/payload/' + rel), 0, rel);
    }

    fixture.state.manifestOverride = null;
    const recovered = await requestPrecache(page);
    assert.equal(recovered.result.ok, true, JSON.stringify(recovered.result));
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('a corrupted cached entry is detected by hash and repaired from the network', { timeout: 35_000 }, async () => {
  const fixture = await startPwaFixture();
  const { context, page } = await openFixture(fixture);
  try {
    const manifest = fixture.makeManifest(fixture.state.version);
    await page.evaluate(
      async ({ cacheName, origin }) => {
        const cache = await caches.open(cacheName);
        await cache.put('/assets/payload/data-b.bin', new Response('corrupted-body'));
        await cache.put('/assets/payload/data-c.bin', new Response('also-wrong-length'));
      },
      { cacheName: manifest.pwaCacheName, origin: fixture.origin }
    );
    fixture.resetRequests();
    const run = await requestPrecache(page);
    assert.equal(run.result.ok, true, JSON.stringify(run.result));
    assert.equal(run.result.failed, 0);
    assert.equal(run.result.downloaded, manifest.precacheTargetCount - 4, 'only install-cached core entries may be reused');
    assert.equal(fixture.count('/assets/payload/data-b.bin'), 1);
    assert.equal(fixture.count('/assets/payload/data-c.bin'), 1);
    const bytes = await page.evaluate(async (cacheName) => {
      const cache = await caches.open(cacheName);
      return await (await cache.match('/assets/payload/data-b.bin')).text();
    }, manifest.pwaCacheName);
    assert.match(bytes, /hajimi-offline-payload-b/);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('a fully cached site still opens offline with network-first navigation fallback', { timeout: 35_000 }, async () => {
  const fixture = await startPwaFixture();
  const { context, page, pageErrors } = await openFixture(fixture);
  try {
    const run = await requestPrecache(page);
    assert.equal(run.result.ok, true, JSON.stringify(run.result));
    await context.setOffline(true);
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(document.getElementById('app')), undefined, { timeout: 10_000 });
    assert.equal(await page.locator('#app').getAttribute('data-version'), fixture.state.version);
    const offlinePayload = await page.evaluate(async () => {
      const response = await fetch('/assets/payload/data-a.bin');
      return { status: response.status, text: await response.text() };
    });
    assert.equal(offlinePayload.status, 200);
    assert.match(offlinePayload.text, /hajimi-offline-payload-a/);
    assert.match(await page.locator('#app').textContent(), /fixture e2e-v1/);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.setOffline(false).catch(() => {});
    await context.close();
    await fixture.close();
  }
});

test('PWA status counts expected-target coverage, ignoring runtime extras and refusing to mask a missing target', { timeout: 35_000 }, async () => {
  const fixture = await startPwaFixture();
  const { context, page, pageErrors } = await openFixture(fixture);
  try {
    const manifest = fixture.makeManifest(fixture.state.version);
    let status = await requestPwaStatus(page);
    assert.equal(status.timedOut, undefined);
    assert.equal(status.expectedEntries, manifest.precacheTargetCount);
    assert.equal(status.cachedEntries, 4, 'only install-cached core targets count as coverage');
    assert.equal(status.coverageComplete, false);
    assert.equal(status.offlineReady, false);

    const run = await requestPrecache(page);
    assert.equal(run.result.ok, true, JSON.stringify(run.result));
    assert.equal(run.result.total, manifest.precacheTargetCount);
    status = await requestPwaStatus(page);
    assert.equal(status.cachedEntries, manifest.precacheTargetCount);
    assert.equal(status.expectedEntries, manifest.precacheTargetCount);
    assert.equal(status.extraCachedEntries, 0);
    assert.equal(status.missingEntriesCount, 0);
    assert.equal(status.coverageComplete, true);
    assert.equal(status.offlineReady, true);

    // Workbench runtime lazily writes unrelated terminal modules into the same
    // bucket. They must not inflate the coverage numerator.
    await page.evaluate(async (cacheName) => {
      const cache = await caches.open(cacheName);
      await cache.put('/node_modules/@xterm/xterm/lib/xterm.js', new Response('runtime-extra-one'));
      await cache.put('/node_modules/@xterm/addon-webgl/lib/addon-webgl.js', new Response('runtime-extra-two'));
    }, manifest.pwaCacheName);
    status = await requestPwaStatus(page);
    assert.equal(status.cachedEntries, manifest.precacheTargetCount);
    assert.equal(status.expectedEntries, manifest.precacheTargetCount);
    assert.equal(status.extraCachedEntries, 2);
    assert.equal(status.offlineReady, true);

    // Old code compared raw bucket size >= expected count. With two extras a
    // missing target would still look ready; set coverage must catch it.
    await page.evaluate(async (cacheName) => {
      const cache = await caches.open(cacheName);
      await cache.delete('/assets/payload/data-a.bin');
    }, manifest.pwaCacheName);
    status = await requestPwaStatus(page);
    assert.equal(status.cachedEntries, manifest.precacheTargetCount - 1);
    assert.equal(status.expectedEntries, manifest.precacheTargetCount);
    assert.equal(status.extraCachedEntries, 2);
    assert.equal(status.missingEntriesCount, 1);
    assert.equal(status.offlineReady, false);
    assert.match(status.missingEntries[0], /\/assets\/payload\/data-a\.bin$/);
    assert.equal(status.coverageComplete, false);

    const baseStatus = await requestPwaStatus(page, false);
    assert.equal(baseStatus.expectedEntries, manifest.basePrecacheTargetCount);
    assert.equal(baseStatus.expectedEntries, manifest.precacheTargetCount - manifest.fullSdkAssetFiles.length);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});
