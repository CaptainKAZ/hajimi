// SPDX-License-Identifier: Apache-2.0
// Cross-window ownership tests: cache generations, maintenance exclusion and
// the cross-window WebHID hardware lease.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { startPwaFixture } from './pwa-fixture-server.mjs';

let browser;

before(async () => {
  const bundled = process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '';
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (bundled && fs.existsSync(bundled) ? bundled : undefined);
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
});

after(async () => {
  if (browser) await browser.close();
});

async function waitForController(page) {
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 15_000 });
  await page.waitForFunction(
    async () => {
      const reg = await navigator.serviceWorker.getRegistration('./');
      return Boolean(reg && reg.active && reg.active.state === 'activated');
    },
    undefined,
    { timeout: 15_000 }
  );
}

async function openPage(context, fixture) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(fixture.origin + '/');
  await waitForController(page);
  return { page, errors };
}

async function precache(page, timeoutMs = 15_000) {
  return page.evaluate(async (watchdog) => {
    const id = 'mw-precache-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    return await new Promise((resolve) => {
      const ch = new BroadcastChannel('hajimi-hw-bridge');
      const timer = setTimeout(() => {
        ch.close();
        resolve({ timedOut: true });
      }, 20_000);
      ch.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.id !== id) return;
        if (msg.type === 'host.pwaPrecacheResult') {
          clearTimeout(timer);
          ch.close();
          resolve(msg);
        }
      };
      ch.postMessage({ type: 'host.pwaPrecache', id, includeFullSdk: true, timeoutMs: watchdog });
    });
  }, timeoutMs);
}

async function clearCache(page) {
  return page.evaluate(async () => {
    const id = 'mw-clear-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    return await new Promise((resolve) => {
      const ch = new BroadcastChannel('hajimi-hw-bridge');
      const timer = setTimeout(() => {
        ch.close();
        resolve({ timedOut: true });
      }, 12_000);
      ch.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.id !== id || msg.type !== 'host.pwaClearCacheResult') return;
        clearTimeout(timer);
        ch.close();
        resolve(msg);
      };
      ch.postMessage({ type: 'host.pwaClearCache', id });
    });
  });
}

async function sendBridgeRequest(page, type, extra, collectMs = 600) {
  return page.evaluate(
    async ({ type, extra, collectMs }) => {
      const id = 'mw-hw-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      const messages = [];
      const ch = new BroadcastChannel('hajimi-hw-bridge');
      ch.onmessage = (event) => {
        if (event.data && event.data.id === id) messages.push(event.data);
      };
      ch.postMessage({ type, id, ...extra });
      await new Promise((resolve) => setTimeout(resolve, collectMs));
      ch.close();
      return messages;
    },
    { type, extra, collectMs }
  );
}

test('a new generation is fully cached without deleting the cache an old window still needs offline', { timeout: 60_000 }, async () => {
  const fixture = await startPwaFixture();
  fixture.state.assets.set('payload/old-only.bin', Buffer.from('old-generation-only-'.repeat(20)));
  const context = await browser.newContext();
  try {
    const first = await openPage(context, fixture);
    const second = await openPage(context, fixture);
    assert.equal(await first.page.locator('#app').getAttribute('data-version'), 'e2e-v1-000000000001');
    const firstRun = await precache(first.page);
    assert.equal(firstRun.ok, true, JSON.stringify(firstRun));

    // The next deployment removes an old lazy chunk. Only the previous cache
    // generation can still satisfy the old page while it is open.
    fixture.state.assets.delete('payload/old-only.bin');
    fixture.setVersion('e2e-v2-000000000002');
    await first.page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('./');
      await reg.update();
    });
    await first.page.waitForSelector('#hajimi-update-banner[data-hajimi-update-state="ready"]', { timeout: 12_000 });
    await first.page.locator('#hajimi-update-banner button').first().click();
    await first.page.waitForFunction(
      () => document.getElementById('app') && document.getElementById('app').dataset.version === 'e2e-v2-000000000002',
      undefined,
      { timeout: 15_000 }
    );

    // The other window was not force-reloaded by the first window's action.
    await second.page.waitForSelector('#hajimi-update-banner[data-mode="reload"]', { timeout: 10_000 });
    assert.equal(await second.page.locator('#app').getAttribute('data-version'), 'e2e-v1-000000000001');
    const secondRun = await precache(first.page);
    assert.equal(secondRun.ok, true, JSON.stringify(secondRun));
    assert.equal(secondRun.cacheName, 'hajimi-ide-offline-e2e-v2-000000000002');

    const keys = await first.page.evaluate(() => caches.keys());
    assert.ok(keys.includes('hajimi-ide-offline-e2e-v1-000000000001'), 'previous generation survives successful v2 precache');
    assert.ok(keys.includes('hajimi-ide-offline-e2e-v2-000000000002'));

    await context.setOffline(true);
    const oldChunk = await second.page.evaluate(async () => {
      const response = await fetch('/assets/payload/old-only.bin');
      return { status: response.status, text: await response.text() };
    });
    assert.equal(oldChunk.status, 200, 'old window can still lazy-load its removed chunk from the retained generation');
    assert.match(oldChunk.text, /old-generation-only/);
    assert.deepEqual(first.errors, []);
    assert.deepEqual(second.errors, []);
  } finally {
    await context.setOffline(false).catch(() => {});
    await context.close();
    await fixture.close();
  }
});

test('cache clear has one Web Lock owner and is refused while a SW precache job is active', { timeout: 45_000 }, async () => {
  const fixture = await startPwaFixture({
    precacheConfig: { concurrency: 1, maxAttempts: 1, itemTimeoutMs: 1500, retryBaseDelayMs: 20 },
  });
  fixture.state.delays.set('/assets/payload/data-a.bin', 500);
  const context = await browser.newContext();
  try {
    const a = await openPage(context, fixture);
    const b = await openPage(context, fixture);
    const running = precache(a.page);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const busy = await clearCache(b.page);
    assert.equal(busy.timedOut, undefined);
    assert.equal(busy.ok, false);
    assert.equal(busy.errorCode, 'PRECACHE_BUSY');
    assert.equal(busy.deletedCaches, 0);
    assert.match(busy.error, /预缓存正在进行/);
    const finished = await running;
    assert.equal(finished.ok, true, JSON.stringify(finished));
    const cachesAfterJob = await a.page.evaluate(() => caches.keys());
    assert.equal(cachesAfterJob.length, 1);

    await new Promise((resolve) => setTimeout(resolve, 100));
    const [clearA, clearB] = await Promise.all([clearCache(a.page), clearCache(b.page)]);
    assert.equal(clearA.ok, true, JSON.stringify(clearA));
    assert.equal(clearB.ok, true, JSON.stringify(clearB));
    assert.deepEqual(
      [clearA.deletedCaches, clearB.deletedCaches].sort((x, y) => x - y),
      [0, 1],
      'two concurrent clear requests are serialized: only the first lock owner deletes the one generation'
    );
    assert.deepEqual(await a.page.evaluate(() => caches.keys()), []);
    const records = await a.page.evaluate(async () => {
      return await new Promise((resolve) => {
        const open = indexedDB.open('hajimi-pwa-cache-jobs', 1);
        open.onsuccess = () => {
          const req = open.result.transaction('jobs', 'readonly').objectStore('jobs').getAll();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        };
        open.onerror = () => resolve(null);
      });
    });
    assert.deepEqual(records, [], 'maintenance clear also removes the precache job diagnostic record');
    assert.deepEqual(a.errors, []);
    assert.deepEqual(b.errors, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('WebHID open across two windows is a lease: one wins, the other gets HARDWARE_BUSY, close releases it', { timeout: 45_000 }, async () => {
  const fixture = await startPwaFixture();
  const context = await browser.newContext();
  await context.addInitScript(() => {
    window.__hidState = { openCalls: 0, closeCalls: 0, opened: false };
    const device = {
      vendorId: 0x0d28,
      productId: 0x0204,
      productName: 'CMSIS-DAP E2E',
      opened: false,
      async open() {
        if (this.opened) throw new Error('already open');
        this.opened = true;
        window.__hidState.opened = true;
        window.__hidState.openCalls++;
      },
      async close() {
        this.opened = false;
        window.__hidState.opened = false;
        window.__hidState.closeCalls++;
      },
      async sendReport() {},
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(navigator, 'hid', {
      configurable: true,
      value: {
        getDevices: async () => [device],
        requestDevice: async () => [device],
      },
    });
  });
  try {
    const a = await openPage(context, fixture);
    const b = await openPage(context, fixture);
    const firstOpen = await sendBridgeRequest(a.page, 'hid.open', { sessionId: 'lease-session-1' });
    const replies = firstOpen.filter((msg) => msg.type === 'hid.opened');
    assert.equal(replies.length, 2, 'both windows answer or report busy');
    const winners = replies.filter((msg) => msg.ok === true);
    const losers = replies.filter((msg) => msg.ok === false);
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(losers[0].errorCode, 'HARDWARE_BUSY');
    assert.match(losers[0].error, /另一个 HAJIMI 窗口/);
    const states = await Promise.all([
      a.page.evaluate(() => window.__hidState),
      b.page.evaluate(() => window.__hidState),
    ]);
    assert.equal(states.filter((state) => state.opened).length, 1, 'the real device is opened only in the lease owner');
    assert.equal(states.reduce((sum, state) => sum + state.openCalls, 0), 1);

    const closeMessages = await sendBridgeRequest(b.page, 'hid.close', { sessionId: 'lease-session-1' });
    assert.ok(closeMessages.some((msg) => msg.type === 'hid.closed' && msg.ok === true));
    const afterClose = await Promise.all([
      a.page.evaluate(() => window.__hidState),
      b.page.evaluate(() => window.__hidState),
    ]);
    assert.equal(afterClose.filter((state) => state.opened).length, 0);
    assert.equal(afterClose.reduce((sum, state) => sum + state.closeCalls, 0), 1);

    const secondOpen = await sendBridgeRequest(a.page, 'hid.open', { sessionId: 'lease-session-2' });
    const secondReplies = secondOpen.filter((msg) => msg.type === 'hid.opened');
    assert.equal(secondReplies.filter((msg) => msg.ok === true).length, 1, 'closing the session releases the Web Lock');
    assert.equal(secondReplies.filter((msg) => msg.ok === false).length, 1);
    assert.deepEqual(a.errors, []);
    assert.deepEqual(b.errors, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});
