// SPDX-License-Identifier: Apache-2.0
// Offline shell service worker for HAJIMI Web IDE.
// The build replaces the __HAJIMI_*__ placeholders before publishing this file.
// Strictly preserves original HTTP responses without altering security headers.
(function () {
  "use strict";
  const BUILD_VERSION = __HAJIMI_BUILD_VERSION__;
  const CACHE_PREFIX = "hajimi-ide-offline-";
  const CACHE_NAME = CACHE_PREFIX + BUILD_VERSION;
  const CORE_SHELL_URLS = __HAJIMI_CORE_SHELL_URLS__;
  const PRECACHE_CONFIG = Object.freeze(__HAJIMI_PRECACHE_CONFIG__);
  const PRECACHE_JOB_DB = "hajimi-pwa-cache-jobs";
  const PRECACHE_JOB_STORE = "jobs";
  const PRECACHE_JOB_VERSION = 1;
  const activePrecacheJobs = new Map();
  let precacheJobDbPromise = null;
  let maintenanceInProgress = false;

  function toSameOriginUrl(rawPath) {
    try {
      const resolved = new URL(rawPath, self.registration.scope);
      return resolved.origin === self.location.origin ? resolved.href : null;
    } catch (_) {
      return null;
    }
  }

  function isCacheFirstPath(pathname) {
    return (
      pathname.includes("/assets/") ||
      pathname.includes("/toolchain/") ||
      pathname.includes("/svd/") ||
      pathname.includes("/perfetto/") ||
      pathname.includes("/extensions/") ||
      pathname.includes("/out/") ||
      /\.(?:wasm|gz|js|css|svg|png|ico|woff2?)$/i.test(pathname)
    );
  }

  function isManifestOrHtmlPath(pathname) {
    return (
      pathname.endsWith("/") ||
      pathname.endsWith("/index.html") ||
      pathname.endsWith("/manifest.webmanifest") ||
      pathname.endsWith("/assets-manifest.json") ||
      pathname.endsWith("/sdk/index.json")
    );
  }

  async function cacheBestEffort(cache, url) {
    try {
      const resp = await fetch(url, { cache: "no-cache" });
      if (resp && resp.ok && resp.type === "basic") {
        await cache.put(url, resp.clone());
        return true;
      }
    } catch (_) {
      // Individual misses are non-fatal for shell warmup/install.
    }
    return false;
  }

  function openPrecacheJobDb() {
    if (precacheJobDbPromise) return precacheJobDbPromise;
    precacheJobDbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      let req;
      try {
        req = indexedDB.open(PRECACHE_JOB_DB, PRECACHE_JOB_VERSION);
      } catch (err) {
        reject(err);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PRECACHE_JOB_STORE)) {
          db.createObjectStore(PRECACHE_JOB_STORE, { keyPath: "cacheName" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
    }).catch((err) => {
      precacheJobDbPromise = null;
      throw err;
    });
    return precacheJobDbPromise;
  }

  async function writePrecacheJobRecord(record) {
    try {
      const db = await openPrecacheJobDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(PRECACHE_JOB_STORE, "readwrite");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
        tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
        tx.objectStore(PRECACHE_JOB_STORE).put(record);
      });
    } catch (_) {
      // Cache Storage remains the source of truth; diagnostics are best effort.
    }
  }

  async function readPrecacheJobRecord() {
    try {
      const db = await openPrecacheJobDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(PRECACHE_JOB_STORE, "readonly");
        const request = tx.objectStore(PRECACHE_JOB_STORE).get(CACHE_NAME);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error("IndexedDB read failed"));
      });
    } catch (_) {
      return null;
    }
  }

  async function deletePrecacheJobRecord() {
    try {
      const db = await openPrecacheJobDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(PRECACHE_JOB_STORE, "readwrite");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error("IndexedDB delete failed"));
        tx.objectStore(PRECACHE_JOB_STORE).delete(CACHE_NAME);
      });
    } catch (_) {
      // Best effort cleanup only.
    }
  }

  self.addEventListener("install", (event) => {
    event.waitUntil(
      (async () => {
        const isUpgrade = Boolean(self.registration.active);
        const cache = await caches.open(CACHE_NAME);
        await Promise.all(
          CORE_SHELL_URLS.map((rel) => {
            const url = toSameOriginUrl(rel);
            return url ? cacheBestEffort(cache, url) : Promise.resolve(false);
          })
        );
        // First install may take over immediately. Upgrades stay in "waiting"
        // until a page explicitly applies them, so an editor/upload is not
        // switched underneath the user by an automatic background check.
        if (!isUpgrade) await self.skipWaiting();
      })()
    );
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        const keys = (await caches.keys()).filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME);
        if (keys.length > 1) {
          const stale = keys.slice(0, keys.length - 1);
          await Promise.all(stale.map((k) => caches.delete(k)));
        }
        await self.clients.claim();
      })()
    );
  });

  self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (!req || req.method !== "GET") return;
    if (req.headers && req.headers.has("range")) return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.endsWith("/sw-offline.js")) return;

    if (req.mode === "navigate") {
      // Navigation must prefer the live shell: after an update is applied a
      // reload has to show the new HTML immediately instead of the old cached
      // generation (SWR remains fine for manifests and other shell assets).
      event.respondWith(
        (async () => {
          const cache = await caches.open(CACHE_NAME);
          const networkPromise = fetch(req)
            .then((resp) => {
              if (resp && resp.ok && resp.type === "basic") {
                cache.put(req, resp.clone()).catch(() => {});
              }
              return resp;
            })
            .catch(() => null);
          const live = await Promise.race([
            networkPromise,
            new Promise((resolve) => setTimeout(() => resolve(null), 3500)),
          ]);
          if (live) return live;
          const cached =
            (await cache.match(req, { ignoreSearch: true })) ||
            (await cache.match(toSameOriginUrl("./index.html"))) ||
            (await caches.match(req, { ignoreSearch: true })) ||
            (await caches.match(toSameOriginUrl("./index.html")));
          if (cached) {
            event.waitUntil(networkPromise);
            return cached;
          }
          const late = await networkPromise;
          if (late) return late;
          return new Response("Offline", { status: 503, statusText: "Service Unavailable" });
        })()
      );
      return;
    }

    if (isManifestOrHtmlPath(url.pathname)) {
      event.respondWith(
        (async () => {
          const cache = await caches.open(CACHE_NAME);
          const cached =
            (await cache.match(req, { ignoreSearch: req.mode === "navigate" })) ||
            (await cache.match(req, { ignoreSearch: true }));
          const networkPromise = fetch(req)
            .then((resp) => {
              if (resp && resp.ok && resp.type === "basic") {
                cache.put(req, resp.clone()).catch(() => {});
              }
              return resp;
            })
            .catch(() => null);

          if (cached) {
            event.waitUntil(networkPromise);
            return cached;
          }
          const live = await networkPromise;
          if (live) return live;
          if (req.mode === "navigate") {
            const fallback = await cache.match(toSameOriginUrl("./index.html"));
            if (fallback) return fallback;
          }
          return new Response("Offline", { status: 503, statusText: "Service Unavailable" });
        })()
      );
      return;
    }

    if (isCacheFirstPath(url.pathname)) {
      event.respondWith(
        (async () => {
          const cache = await caches.open(CACHE_NAME);
          // Offline precaching uses bare paths. Never alias two seed hashes
          // or serve the same bad entry on the worker's integrity retry.
          const seed = url.pathname.includes("/west-wasm/seed-") && url.searchParams.has("sha256");
          const retry = seed && req.cache === "reload";
          const match = async (store) =>
            (await store.match(req)) ||
            (seed ? store.match(url.origin + url.pathname) : store.match(req, { ignoreSearch: true }));
          const currentHit = !retry && await match(cache);
          if (currentHit) return currentHit;
          try {
            const resp = await fetch(req);
            if (resp && resp.ok && resp.type === "basic") {
              cache.put(req, resp.clone()).catch(() => {});
              return resp;
            }
            const staleFallback = !retry && await match(caches);
            if (staleFallback) return staleFallback;
            return resp;
          } catch (_) {
            const staleFallback = !retry && await match(caches);
            if (staleFallback) return staleFallback;
            return new Response("Offline", { status: 503, statusText: "Service Unavailable" });
          }
        })()
      );
    }
  });

  async function broadcastPrecache(job, payload) {
    for (const sub of job.subscribers.values()) {
      try {
        sub.client.postMessage({
          ...payload,
          type: "hajimi.pwa.precacheProgress",
          requestId: sub.requestId,
          jobId: job.jobId,
          cacheName: CACHE_NAME,
        });
      } catch (_) {
        // A closed tab is not allowed to abort the shared cache job.
      }
    }
  }

  function subscriberKey(source, requestId) {
    return (source.id || "client") + "\u0000" + String(requestId || "");
  }

  function precacheGenerationMismatch(manifest) {
    const expected = manifest && typeof manifest.pwaCacheName === "string" ? manifest.pwaCacheName : "";
    return Boolean(expected && expected !== CACHE_NAME);
  }

  async function collectPrecachePlan(extraUrls, includeFullSdk) {
    const urls = new Set();
    const metaByUrl = new Map();
    const add = (rel, meta) => {
      if (!rel || typeof rel !== "string") return;
      const full = toSameOriginUrl(rel);
      if (!full) return;
      urls.add(full);
      if (meta && typeof meta === "object") metaByUrl.set(full, meta);
    };

    for (const rel of CORE_SHELL_URLS) add(rel);
    if (Array.isArray(extraUrls)) {
      for (const rel of extraUrls) add(rel);
    }

    let manifest = null;
    try {
      const manifestUrl = toSameOriginUrl("./assets/assets-manifest.json");
      if (manifestUrl) {
        const resp = await fetch(manifestUrl, { cache: "no-store" });
        if (resp && resp.ok) {
          manifest = await resp.json();
          if (precacheGenerationMismatch(manifest)) {
            const err = new Error(
              "预缓存清单版本与当前 Service Worker 不一致，请刷新页面后再试。"
            );
            err.code = "CACHE_GENERATION_MISMATCH";
            err.expectedCacheName = manifest.pwaCacheName;
            err.workerCacheName = CACHE_NAME;
            throw err;
          }
          if (manifest && typeof manifest === "object") {
            const precacheFileMeta =
              manifest.precacheFileMeta && typeof manifest.precacheFileMeta === "object"
                ? manifest.precacheFileMeta
                : {};
            const optionalFullSdk = new Set(
              Array.isArray(manifest.fullSdkAssetFiles)
                ? manifest.fullSdkAssetFiles.map((r) => String(r).replace(/^\/+/, ""))
                : []
            );
            if (Array.isArray(manifest.precacheTargets)) {
              // The build emits this explicit target list so the SW and the
              // status coverage check cannot drift on derived fields such as
              // gdbManifest or future SDKS.
              for (const raw of manifest.precacheTargets) {
                if (typeof raw !== "string" || !raw) continue;
                const clean = raw.replace(/^\.\//, "").replace(/^\/+/, "");
                if (!includeFullSdk && clean.startsWith("assets/") && optionalFullSdk.has(clean.slice("assets/".length))) {
                  continue;
                }
                const meta = clean.startsWith("assets/")
                  ? manifest.fileHashes && manifest.fileHashes[clean.slice("assets/".length)]
                  : precacheFileMeta[clean];
                add(raw, meta);
              }
            } else {
              // Backward compatibility for already-published manifests that
              // predate precacheTargets.
              if (Array.isArray(manifest.precacheShellFiles)) {
                for (const rel of manifest.precacheShellFiles) {
                  if (typeof rel === "string") {
                    const clean = rel.replace(/^\.\//, "").replace(/^\/+/, "");
                    add("./" + clean, precacheFileMeta[clean]);
                  }
                }
              }
              const hashedRels = new Set();
              if (manifest.fileHashes && typeof manifest.fileHashes === "object") {
                for (const rel of Object.keys(manifest.fileHashes)) {
                  const clean = rel.replace(/^\/+/, "");
                  if (!includeFullSdk && optionalFullSdk.has(clean)) continue;
                  hashedRels.add(clean);
                  add("./assets/" + clean, manifest.fileHashes[rel]);
                }
              }
              if (manifest.workspaceSeed) {
                const clean = String(manifest.workspaceSeed).replace(/^\/+/, "");
                add("./assets/" + clean, manifest.fileHashes && manifest.fileHashes[clean]);
              }
              if (manifest.sdkIndex) add("./assets/" + String(manifest.sdkIndex).replace(/^\/+/, ""));
              for (const gdbRel of [manifest.gdbWasm, manifest.gdbJs, manifest.gdbManifest]) {
                if (typeof gdbRel === "string" && gdbRel) {
                  const norm = gdbRel.replace(/^\/+/, "").replace(/^assets\//, "");
                  if (!hashedRels.has(norm)) {
                    add("./assets/" + norm, manifest.fileHashes && manifest.fileHashes[norm]);
                  }
                }
              }
              if (manifest.svd && typeof manifest.svd === "object") {
                for (const svdRel of Object.values(manifest.svd)) {
                  if (typeof svdRel === "string" && svdRel) {
                    const norm = svdRel.replace(/^\/+/, "").replace(/^assets\//, "");
                    if (!hashedRels.has(norm)) {
                      add("./assets/" + norm, manifest.fileHashes && manifest.fileHashes[norm]);
                    }
                  }
                }
              }
            }
          }
        }
      }
    } catch (err) {
      if (err && err.code === "CACHE_GENERATION_MISMATCH") throw err;
      // Keep core shell targets if the manifest is temporarily unavailable.
    }
    return { targets: Array.from(urls), metaByUrl };
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function sha256Hex(buffer) {
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  async function validateResponseBytes(buffer, meta) {
    if (!meta || typeof meta !== "object") return;
    if (typeof meta.size === "number" && buffer.byteLength !== meta.size) {
      throw new Error("size mismatch: expected " + meta.size + ", got " + buffer.byteLength);
    }
    if (typeof meta.sha256 === "string" && /^[0-9a-f]{64}$/i.test(meta.sha256)) {
      const actual = await sha256Hex(buffer);
      if (actual !== meta.sha256.toLowerCase()) {
        throw new Error("SHA-256 mismatch");
      }
    }
  }

  async function cachedEntryIsValid(cache, url, meta) {
    const hit = await cache.match(url);
    if (!hit) return false;
    try {
      const buffer = await hit.clone().arrayBuffer();
      await validateResponseBytes(buffer, meta);
      return true;
    } catch (_) {
      await cache.delete(url).catch(() => false);
      return false;
    }
  }

  function describeError(err, timeoutMs) {
    if (!err) return { reason: "unknown error", status: undefined };
    if (err.name === "AbortError") {
      return { reason: "timeout after " + timeoutMs + "ms", status: undefined };
    }
    return {
      reason: (err.name && err.name !== "Error" ? err.name + ": " : "") + String(err.message || err),
      status: typeof err.status === "number" ? err.status : undefined,
    };
  }

  async function downloadPrecacheTarget(cache, url, meta, job) {
    const cfg = PRECACHE_CONFIG;
    let lastReason = "not attempted";
    let lastStatus;
    for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
      job.retrying = attempt > 1 ? 1 : 0;
      job.currentUrl = url;
      emitPrecacheProgress(job, true);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), cfg.itemTimeoutMs);
      try {
        const resp = await fetch(url, { cache: "no-cache", signal: controller.signal });
        if (!resp || !resp.ok) {
          const status = resp && typeof resp.status === "number" ? resp.status : 0;
          const error = new Error("HTTP " + status);
          error.status = status;
          throw error;
        }
        if (resp.type !== "basic") {
          const error = new Error("unexpected response type: " + resp.type);
          throw error;
        }
        const storeCopy = resp.clone();
        const bytes = await resp.arrayBuffer();
        await validateResponseBytes(bytes, meta);
        await cache.put(url, storeCopy);
        clearTimeout(timer);
        job.retrying = 0;
        return { ok: true, attempts: attempt };
      } catch (err) {
        clearTimeout(timer);
        const described = describeError(err, cfg.itemTimeoutMs);
        lastReason = described.reason;
        lastStatus = described.status;
        if (attempt < cfg.maxAttempts) {
          const backoff = cfg.retryBaseDelayMs * Math.pow(2, attempt - 1);
          emitPrecacheProgress(job, true);
          await delay(Math.round(backoff + Math.random() * backoff * 0.25));
        }
      }
    }
    job.retrying = 0;
    return { ok: false, attempts: cfg.maxAttempts, reason: lastReason, status: lastStatus };
  }

  function ensureJobRecord(job, status) {
    const failedItems = job.failures.map((item) => ({
      url: item.url,
      reason: item.reason,
      ...(typeof item.status === "number" ? { status: item.status } : {}),
      attempts: item.attempts,
    }));
    return {
      cacheName: CACHE_NAME,
      jobId: job.jobId,
      status,
      includeFullSdk: job.includeFullSdk,
      startedAt: job.startedAt,
      updatedAt: Date.now(),
      total: job.total,
      done: job.done,
      reused: job.reused,
      downloaded: job.downloaded,
      failed: job.failed,
      retrying: job.retrying,
      currentUrl: job.currentUrl || "",
      failedItems: failedItems.slice(0, 100),
      errorCode: job.errorCode || "",
      error: job.error || "",
      finished: status !== "running",
    };
  }

  function persistJobSnapshot(job, status, force) {
    const now = Date.now();
    if (!force && now - job.lastPersistAt < 500) return;
    job.lastPersistAt = now;
    void writePrecacheJobRecord(ensureJobRecord(job, status));
  }

  function emitPrecacheProgress(job, urgent) {
    const now = Date.now();
    if (!urgent && now - job.lastEmitAt < 100) return;
    job.lastEmitAt = now;
    void broadcastPrecache(job, {
      done: job.done,
      total: job.total,
      cached: job.reused + job.downloaded,
      failed: job.failed,
      reused: job.reused,
      downloaded: job.downloaded,
      retrying: job.retrying,
      currentUrl: job.currentUrl || "",
      finished: false,
      status: "running",
      errorCode: "",
      error: "",
    });
    persistJobSnapshot(job, "running", false);
  }

  async function finishPrecacheWithError(job, err) {
    job.errorCode = (err && err.code) || "PRECACHE_JOB_FAILED";
    job.error = err && err.message ? String(err.message) : String(err);
    job.status = "failed";
    job.finishedAt = Date.now();
    await writePrecacheJobRecord(ensureJobRecord(job, "failed"));
    await broadcastPrecache(job, {
      done: job.done,
      total: job.total,
      cached: job.reused + job.downloaded,
      failed: job.failed,
      reused: job.reused,
      downloaded: job.downloaded,
      retrying: 0,
      currentUrl: "",
      finished: true,
      status: "failed",
      errorCode: job.errorCode,
      error: job.error,
      failedItems: job.failures.slice(0, 100),
    });
  }

  async function executePrecacheJob(job) {
    try {
      const cache = await caches.open(CACHE_NAME);
      const plan = await collectPrecachePlan(job.extraUrls, job.includeFullSdk);
      job.total = plan.targets.length;
      emitPrecacheProgress(job, true);
      let nextIndex = 0;
      const workerCount = Math.max(1, Math.min(PRECACHE_CONFIG.concurrency, plan.targets.length));
      const runners = [];
      for (let w = 0; w < workerCount; w++) {
        runners.push(
          (async () => {
            while (true) {
              const index = nextIndex++;
              if (index >= plan.targets.length) return;
              const url = plan.targets[index];
              const meta = plan.metaByUrl.get(url);
              let outcome;
              if (await cachedEntryIsValid(cache, url, meta)) {
                job.reused++;
                outcome = { ok: true, reused: true };
              } else {
                outcome = await downloadPrecacheTarget(cache, url, meta, job);
                if (outcome.ok) job.downloaded++;
              }
              if (outcome.ok) {
                job.currentUrl = url;
                job.done++;
                job.failedCountInARow = 0;
              } else {
                job.failed++;
                job.failedCountInARow++;
                job.failures.push({
                  url,
                  reason: outcome.reason || "unknown error",
                  status: outcome.status,
                  attempts: outcome.attempts || PRECACHE_CONFIG.maxAttempts,
                });
                job.done++;
              }
              emitPrecacheProgress(job, false);
            }
          })()
        );
      }
      await Promise.all(runners);
      job.currentUrl = "";
      job.retrying = 0;

      if (job.failed === 0 && job.total > 0) {
        // Do not delete the previous generation here: another window may
        // still be running the old page and lazily loading old chunks.
        // Activation keeps one previous generation; explicit maintenance
        // clear is the only operation allowed to remove it immediately.
        job.status = "complete";
        job.errorCode = "";
        job.error = "";
      } else {
        job.status = "partial";
        job.errorCode = "PRECACHE_PARTIAL";
        job.error = job.failed + " 项离线资源下载失败";
      }
      job.finishedAt = Date.now();
      await writePrecacheJobRecord(ensureJobRecord(job, job.status));
      await broadcastPrecache(job, {
        done: job.done,
        total: job.total,
        cached: job.reused + job.downloaded,
        failed: job.failed,
        reused: job.reused,
        downloaded: job.downloaded,
        retrying: 0,
        currentUrl: "",
        finished: true,
        status: job.status,
        errorCode: job.errorCode,
        error: job.error,
        failedItems: job.failures.slice(0, 100),
      });
    } catch (err) {
      await finishPrecacheWithError(job, err);
    } finally {
      activePrecacheJobs.delete(CACHE_NAME);
    }
  }

  function attachPrecacheSubscriber(event, msg) {
    if (maintenanceInProgress) {
      const client = event.source;
      if (client && typeof client.postMessage === "function") {
        client.postMessage({
          type: "hajimi.pwa.precacheProgress",
          requestId: msg.requestId || "",
          jobId: "",
          cacheName: CACHE_NAME,
          done: 0,
          total: 0,
          cached: 0,
          failed: 0,
          reused: 0,
          downloaded: 0,
          retrying: 0,
          currentUrl: "",
          finished: true,
          status: "failed",
          errorCode: "CACHE_MAINTENANCE_BUSY",
          error: "缓存正在清理，请稍后重试预缓存。",
          failedItems: [],
        });
      }
      return;
    }
    const includeFullSdk = msg.includeFullSdk !== false;
    let job = activePrecacheJobs.get(CACHE_NAME);
    if (job && job.includeFullSdk !== includeFullSdk) {
      const client = event.source;
      if (client && typeof client.postMessage === "function") {
        client.postMessage({
          type: "hajimi.pwa.precacheProgress",
          requestId: msg.requestId || "",
          jobId: job.jobId,
          cacheName: CACHE_NAME,
          done: job.done,
          total: job.total,
          cached: job.reused + job.downloaded,
          failed: job.failed,
          reused: job.reused,
          downloaded: job.downloaded,
          retrying: 0,
          currentUrl: job.currentUrl || "",
          finished: true,
          status: "failed",
          errorCode: "PRECACHE_OPTIONS_BUSY",
          error: "已有使用另一组缓存选项的任务正在进行，请稍后重试。",
          failedItems: [],
        });
      }
      return;
    }
    if (!job) {
      job = {
        jobId: msg.requestId || "pwa-job-" + Date.now(),
        includeFullSdk,
        extraUrls: Array.isArray(msg.urls) ? msg.urls : undefined,
        startedAt: Date.now(),
        subscribers: new Map(),
        total: 0,
        done: 0,
        reused: 0,
        downloaded: 0,
        failed: 0,
        retrying: 0,
        currentUrl: "",
        failures: [],
        errorCode: "",
        error: "",
        lastEmitAt: 0,
        lastPersistAt: 0,
        failedCountInARow: 0,
        status: "running",
      };
      activePrecacheJobs.set(CACHE_NAME, job);
      const source = event.source;
      if (source) {
        job.subscribers.set(subscriberKey(source, msg.requestId), {
          client: source,
          requestId: msg.requestId || "",
        });
      }
      job.promise = executePrecacheJob(job);
      event.waitUntil(job.promise);
      return;
    }
    const source = event.source;
    if (source) {
      job.subscribers.set(subscriberKey(source, msg.requestId), {
        client: source,
        requestId: msg.requestId || "",
      });
      try {
        source.postMessage({
          type: "hajimi.pwa.precacheProgress",
          requestId: msg.requestId || "",
          jobId: job.jobId,
          cacheName: CACHE_NAME,
          done: job.done,
          total: job.total,
          cached: job.reused + job.downloaded,
          failed: job.failed,
          reused: job.reused,
          downloaded: job.downloaded,
          retrying: job.retrying,
          currentUrl: job.currentUrl || "",
          finished: false,
          status: "running",
          errorCode: "",
          error: "",
        });
      } catch (_) {
        // Client disappeared between attach and snapshot.
      }
    }
    event.waitUntil(job.promise);
  }

  self.addEventListener("message", (event) => {
    const msg = event && event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "hajimi.pwa.skipWaiting" || msg.type === "SKIP_WAITING") {
      if (msg.protocolVersion === 2) {
        event.waitUntil(self.skipWaiting());
        return;
      }
      // Compatibility bridge for pages running the pre-state-machine client:
      // they only posted skipWaiting and did not reload on controllerchange.
      // Navigate that legacy client once after activation so it cannot stay on
      // "切换中..." forever. New clients use protocolVersion 2 and reload
      // themselves from the controllerchange handler.
      event.waitUntil(
        (async () => {
          const source = event.source;
          await self.skipWaiting();
          if (source && typeof source.navigate === "function") {
            try {
              await source.navigate(source.url);
            } catch (_) {
              // Closed/ineligible WindowClient; nothing else to do.
            }
          }
        })()
      );
      return;
    }

    if (msg.type === "hajimi.pwa.warmup") {
      event.waitUntil(
        (async () => {
          const cache = await caches.open(CACHE_NAME);
          const list = Array.isArray(msg.urls) ? msg.urls : [];
          for (const raw of list) {
            const url = toSameOriginUrl(raw);
            if (!url) continue;
            const hit = await cache.match(url);
            if (!hit) await cacheBestEffort(cache, url);
          }
        })()
      );
      return;
    }

    if (msg.type === "hajimi.pwa.precacheAll") {
      attachPrecacheSubscriber(event, msg);
      return;
    }

    if (msg.type === "hajimi.pwa.status") {
      const requestId = msg.requestId || "";
      event.waitUntil(
        (async () => {
          const cache = await caches.open(CACHE_NAME);
          const entries = await cache.keys();
          const lastJob = await readPrecacheJobRecord();
          const payload = {
            type: "hajimi.pwa.statusResult",
            requestId,
            cacheVersion: BUILD_VERSION,
            cacheName: CACHE_NAME,
            cachedEntries: entries.length,
            activeJob: activePrecacheJobs.has(CACHE_NAME),
            lastJob,
          };
          if (event.source && typeof event.source.postMessage === "function") {
            event.source.postMessage(payload);
          }
        })()
      );
      return;
    }

    if (msg.type === "hajimi.pwa.clearCache") {
      const requestId = msg.requestId || "";
      event.waitUntil(
        (async () => {
          const source = event.source;
          const reply = (payload) => {
            if (source && typeof source.postMessage === "function") {
              source.postMessage({
                type: "hajimi.pwa.clearCacheResult",
                requestId,
                ...payload,
              });
            }
          };
          if (activePrecacheJobs.size > 0) {
            reply({
              ok: false,
              errorCode: "PRECACHE_BUSY",
              error: "预缓存正在进行，请等待完成或稍后再清空缓存。",
              deletedCaches: 0,
            });
            return;
          }
          maintenanceInProgress = true;
          try {
            const keys = (await caches.keys()).filter((key) => key.startsWith(CACHE_PREFIX));
            let deletedCaches = 0;
            for (const key of keys) {
              if (await caches.delete(key)) deletedCaches++;
            }
            await deletePrecacheJobRecord();
            reply({ ok: true, deletedCaches });
          } catch (err) {
            reply({
              ok: false,
              errorCode: "CACHE_CLEAR_FAILED",
              error: err && err.message ? err.message : String(err),
              deletedCaches: 0,
            });
          } finally {
            maintenanceInProgress = false;
          }
        })()
      );
    }
  });
})();
