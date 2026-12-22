// SPDX-License-Identifier: Apache-2.0
// Small real-HTTP fixture for browser PWA tests. It deliberately does not build
// the multi-hundred-MB production site; the generated worker/bridge/registration
// code is the same code that build_gh_pages.mjs publishes.
import crypto from 'node:crypto';
import http from 'node:http';
import {
  HAJIMI_HW_BRIDGE_JS,
  buildServiceWorkerRegistrationCode,
  renderOfflineServiceWorkerJs,
} from '../../scripts/build_gh_pages.mjs';

const CORE_SHELL_URLS = ['./', './index.html', './assets-manifest.json', './assets/assets-manifest.json'];

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export async function startPwaFixture(options = {}) {
  const state = {
    version: options.version || 'e2e-v1-000000000001',
    assets: new Map([
      ['out/app.js', Buffer.from('export const hajimiFixture = true;\n')],
      ['out/app.css', Buffer.from('body { color: #1e1e1e; }\n')],
      ['payload/data-a.bin', Buffer.from('hajimi-offline-payload-a\n'.repeat(64))],
      ['payload/data-b.bin', Buffer.from('hajimi-offline-payload-b\n'.repeat(64))],
      ['payload/data-c.bin', Buffer.from('hajimi-offline-payload-c\n'.repeat(64))],
      ['payload/fail.bin', Buffer.from('hajimi-offline-payload-fail\n'.repeat(64))],
      ['payload/hang.bin', Buffer.from('hajimi-offline-payload-hang\n'.repeat(64))],
      ['payload/full-sdk.bin', Buffer.from('hajimi-offline-full-sdk\n'.repeat(64))],
    ]),
    failures: new Map(),
    delays: new Map(),
    hangs: new Set(),
    requests: [],
    manifestOverride: null,
    swVersionOverride: null,
    manifestRequests: 0,
  };

  function makeManifest(name) {
    const precacheShellFiles = [...state.assets.keys()].filter((key) => key.startsWith('out/')).sort();
    const fullSdkAssetFiles = [...state.assets.keys()].filter((key) => key.startsWith('payload/full-sdk'));
    const fileHashes = {};
    for (const key of [...state.assets.keys()].filter((key) => key.startsWith('payload/')).sort()) {
      const bytes = state.assets.get(key);
      fileHashes[key] = { size: bytes.length, sha256: sha256(bytes) };
    }
    const precacheFileMeta = {};
    for (const rel of precacheShellFiles) {
      const bytes = state.assets.get(rel);
      precacheFileMeta[rel] = { size: bytes.length, sha256: sha256(bytes) };
    }
    const cacheName = `hajimi-ide-offline-${name}`;
    const targetUrls = new Set(CORE_SHELL_URLS.map((rel) => new URL(rel, 'https://fixture.invalid/').pathname));
    for (const rel of precacheShellFiles) targetUrls.add('/' + rel);
    for (const rel of Object.keys(fileHashes)) {
      if (fullSdkAssetFiles.includes(rel)) continue;
      targetUrls.add('/assets/' + rel);
    }
    return {
      schemaVersion: 1,
      version: '1.0.0',
      commit: name,
      pwaCacheName: cacheName,
      workspaceSeed: '',
      sdkIndex: '',
      svd: {},
      gdbWasm: null,
      gdbJs: null,
      gdbManifest: null,
      precacheShellFiles,
      precacheFileMeta,
      fullSdkAssetFiles,
      fileHashes,
      basePrecacheTargetCount: targetUrls.size,
      precacheTargetCount: targetUrls.size + fullSdkAssetFiles.length,
    };
  }

  function renderPage(version) {
    return [
      '<!doctype html>',
      '<html><head><meta charset="utf-8"><title>HAJIMI PWA fixture</title></head>',
      `<body><main id="app" data-version="${version}">fixture ${version}</main>`,
      '<script src="/hajimi-hw-bridge.js"></script>',
      '<script>',
      `window.__HAJIMI_BUILD_COMMIT__ = ${JSON.stringify(version)};`,
      buildServiceWorkerRegistrationCode(),
      '</script></body></html>',
    ].join('\n');
  }

  function renderWorker() {
    return renderOfflineServiceWorkerJs(state.swVersionOverride || state.version, {
      coreShellUrls: CORE_SHELL_URLS,
      precacheConfig: {
        concurrency: 3,
        maxAttempts: 2,
        itemTimeoutMs: 800,
        retryBaseDelayMs: 30,
        ...(options.precacheConfig || {}),
      },
    });
  }

  function record(req, path, status) {
    state.requests.push({ method: req.method, path, status, at: Date.now() });
  }

  function json(res, value, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  }

  const server = http.createServer(async (req, res) => {
    const path = new URL(req.url || '/', 'http://fixture.local').pathname;

    if (path === '/sw-offline.js') {
      record(req, path, 200);
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      res.end(renderWorker());
      return;
    }
    if (path === '/hajimi-hw-bridge.js') {
      record(req, path, 200);
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      res.end(HAJIMI_HW_BRIDGE_JS);
      return;
    }
    if (path === '/' || path === '/index.html') {
      record(req, path, 200);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderPage(state.version));
      return;
    }
    if (path === '/assets-manifest.json' || path === '/assets/assets-manifest.json') {
      if (path === '/assets/assets-manifest.json') state.manifestRequests++;
      record(req, path, 200);
      json(res, state.manifestOverride || makeManifest(state.version));
      return;
    }
    if (path.startsWith('/out/')) {
      const rel = path.slice(1);
      const bytes = state.assets.get(rel);
      if (!bytes) {
        record(req, path, 404);
        res.writeHead(404, { 'Cache-Control': 'no-store' });
        res.end('not found');
        return;
      }
      const remainingFailures = state.failures.get(path) || 0;
      if (remainingFailures > 0) {
        state.failures.set(path, remainingFailures - 1);
        record(req, path, 503);
        res.writeHead(503, { 'Cache-Control': 'no-store' });
        res.end('fixture failure');
        return;
      }
      record(req, path, 200);
      res.writeHead(200, {
        'Content-Type': rel.endsWith('.js') ? 'text/javascript' : 'text/css',
        'Content-Length': String(bytes.length),
        'Cache-Control': 'no-store',
      });
      res.end(bytes);
      return;
    }
    if (path.startsWith('/assets/')) {
      const rel = path.slice('/assets/'.length);
      const bytes = state.assets.get(rel);
      if (!bytes) {
        record(req, path, 404);
        res.writeHead(404, { 'Cache-Control': 'no-store' });
        res.end('not found');
        return;
      }
      if (state.hangs.has(path)) {
        record(req, path, 0);
        req.on('close', () => {});
        return;
      }
      const delayMs = state.delays.get(path) || 0;
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (res.destroyed) return;
      const remainingFailures = state.failures.get(path) || 0;
      if (remainingFailures > 0) {
        state.failures.set(path, remainingFailures - 1);
        record(req, path, 503);
        res.writeHead(503, { 'Cache-Control': 'no-store' });
        res.end('fixture failure');
        return;
      }
      record(req, path, 200);
      res.writeHead(200, {
        'Content-Type': rel.endsWith('.js') ? 'text/javascript' : 'application/octet-stream',
        'Content-Length': String(bytes.length),
        'Cache-Control': 'no-store',
      });
      res.end(bytes);
      return;
    }
    record(req, path, 404);
    res.writeHead(404, { 'Cache-Control': 'no-store' });
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    state,
    makeManifest,
    setVersion(version) {
      state.version = version;
    },
    resetRequests() {
      state.requests.length = 0;
    },
    count(path, status) {
      return state.requests.filter((item) => item.path === path && (status === undefined || item.status === status)).length;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
