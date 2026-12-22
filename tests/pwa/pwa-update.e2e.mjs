// SPDX-License-Identifier: Apache-2.0
// Real browser upgrade tests: waiting worker, explicit activation, reload-once,
// recoverable failure, and compatibility with the previous page bootstrap.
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

async function openPage(fixture) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(fixture.origin + '/');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 15_000 });
  await page.waitForFunction(
    async () => {
      const reg = await navigator.serviceWorker.getRegistration('./');
      return Boolean(reg && reg.active && reg.active.state === 'activated');
    },
    undefined,
    { timeout: 15_000 }
  );
  return { context, page, errors };
}

async function installNextVersion(page, fixture, version) {
  fixture.setVersion(version);
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration('./');
    await reg.update();
  });
}

async function waitForWaitingUpdate(page) {
  await page.waitForFunction(
    async () => {
      const reg = await navigator.serviceWorker.getRegistration('./');
      return Boolean(reg && reg.waiting && reg.waiting.state === 'installed');
    },
    undefined,
    { timeout: 15_000 }
  );
  await page.waitForSelector('#hajimi-update-banner[data-hajimi-update-state="ready"]', { timeout: 10_000 });
}

function pageVersion(page) {
  return page.locator('#app').getAttribute('data-version');
}

test('an upgrade waits, one click activates and reloads once into the new HTML', { timeout: 40_000 }, async () => {
  const fixture = await startPwaFixture();
  const { context, page, errors } = await openPage(fixture);
  try {
    assert.equal(await pageVersion(page), fixture.state.version);
    await page.evaluate(() => {
      window.__hajimiInitialController = navigator.serviceWorker.controller;
    });
    await installNextVersion(page, fixture, 'e2e-v2-000000000002');
    await waitForWaitingUpdate(page);

    const beforeClick = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('./');
      return {
        sameController: navigator.serviceWorker.controller === window.__hajimiInitialController,
        waitingState: reg.waiting && reg.waiting.state,
        appVersion: document.getElementById('app').dataset.version,
        buttonText: document.querySelector('#hajimi-update-banner button').textContent,
        buttonDisabled: document.querySelector('#hajimi-update-banner button').disabled,
      };
    });
    assert.equal(beforeClick.sameController, true, 'background download must not activate the upgrade');
    assert.equal(beforeClick.waitingState, 'installed');
    assert.equal(beforeClick.appVersion, 'e2e-v1-000000000001');
    assert.equal(beforeClick.buttonText, '立即更新');
    assert.equal(beforeClick.buttonDisabled, false);

    let mainFrameNavigations = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) mainFrameNavigations++;
    });
    await page.locator('#hajimi-update-banner button').first().click();
    await page.waitForFunction(
      () => document.getElementById('app') && document.getElementById('app').dataset.version === 'e2e-v2-000000000002',
      undefined,
      { timeout: 15_000 }
    );
    await page.waitForTimeout(500);
    assert.equal(mainFrameNavigations, 1, 'the applying page reloads exactly once');
    assert.equal(await pageVersion(page), 'e2e-v2-000000000002');
    assert.equal(await page.locator('#hajimi-update-banner').count(), 0, 'new page must not show the old update banner');
    const after = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('./');
      return { waiting: Boolean(reg.waiting), activeState: reg.active && reg.active.state };
    });
    assert.equal(after.waiting, false);
    assert.equal(after.activeState, 'activated');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('a failed activation resets the button instead of hanging in switching, then retry succeeds', { timeout: 45_000 }, async () => {
  const fixture = await startPwaFixture();
  const { context, page, errors } = await openPage(fixture);
  try {
    await installNextVersion(page, fixture, 'e2e-v2-000000000002');
    await waitForWaitingUpdate(page);
    await page.evaluate(() => {
      window.__hajimiRealPostMessage = ServiceWorker.prototype.postMessage;
      ServiceWorker.prototype.postMessage = function () {};
    });
    await page.locator('#hajimi-update-banner button').first().click();
    assert.equal(await page.locator('#hajimi-update-banner').getAttribute('data-hajimi-update-state'), 'applying');
    await page.waitForSelector('#hajimi-update-banner[data-hajimi-update-state="failed"]', { timeout: 12_000 });
    const failed = await page.evaluate(() => {
      const button = document.querySelector('#hajimi-update-banner button');
      return {
        text: button.textContent,
        disabled: button.disabled,
        status: document.querySelector('.hajimi-update-status').textContent,
        appVersion: document.getElementById('app').dataset.version,
      };
    });
    assert.equal(failed.text, '重试更新');
    assert.equal(failed.disabled, false, 'failed switch must never leave a permanently disabled button');
    assert.match(failed.status, /可重试.*当前页面未被刷新/);
    assert.equal(failed.appVersion, 'e2e-v1-000000000001');
    await page.evaluate(() => {
      ServiceWorker.prototype.postMessage = window.__hajimiRealPostMessage;
    });
    await page.locator('#hajimi-update-banner button').first().click();
    await page.waitForFunction(
      () => document.getElementById('app') && document.getElementById('app').dataset.version === 'e2e-v2-000000000002',
      undefined,
      { timeout: 15_000 }
    );
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('legacy skipWaiting message without protocolVersion still activates and navigates the old page once', { timeout: 40_000 }, async () => {
  const fixture = await startPwaFixture();
  const { context, page, errors } = await openPage(fixture);
  try {
    await installNextVersion(page, fixture, 'e2e-v2-000000000002');
    await waitForWaitingUpdate(page);
    let navigations = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations++;
    });
    // This is the exact message shape emitted by the pre-state-machine page:
    // it did not reload itself after controllerchange.
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('./');
      reg.waiting.postMessage({ type: 'hajimi.pwa.skipWaiting' });
    });
    await page.waitForFunction(
      () => document.getElementById('app') && document.getElementById('app').dataset.version === 'e2e-v2-000000000002',
      undefined,
      { timeout: 15_000 }
    );
    await page.waitForTimeout(500);
    assert.equal(await pageVersion(page), 'e2e-v2-000000000002');
    assert.equal(navigations, 1, 'legacy compatibility bridge performs one source navigation');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await fixture.close();
  }
});
