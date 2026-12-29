#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Assemble a same-origin static deployment bundle (pages-dist/) for GitHub Pages / Cloudflare Pages.
 *
 * Usage:
 *   node build_gh_pages.mjs \
 *     --vscode-web-dir <dir> \
 *     --hajimi-ext-dir <dir> \
 *     --plotter-ext-dir <dir> \
 *     --assets-dir <dir> \
 *     [--perfetto-dir <dir>] \
 *     --repo-root <dir> \
 *     --out-dir <dir>
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const MAX_STATIC_FILE_BYTES = 25 * 1024 * 1024;
const MAX_SEED_SINGLE_FILE_BYTES = 512 * 1024;

const SEED_EXCLUDED_DIRS = new Set([
  '.git',
  'build',
  'node_modules',
  '.pages-dist',
  '.sdk-out',
  '.wasm-build',
  '.wasm-out',
  'dist',
  'out',
  'zephyr',
]);

const SEED_ALLOWED_EXTS = new Set([
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.S',
  '.s',
  '.dts',
  '.dtsi',
  '.overlay',
  '.conf',
  '.yml',
  '.yaml',
  '.json',
  '.md',
  '.txt',
  '.cmake',
  '.sh',
  '.py',
]);

const SEED_ALLOWED_NAMES = new Set(['CMakeLists.txt', 'Kconfig', 'Makefile', 'prj.conf']);

const BOARD_SVD_SOURCES = [
  {
    board: 'robomaster_board_c',
    sourceRelPath: 'boards/dji/robomaster_board_c/support/stm32f407.svd',
  },
  {
    board: 'robomaster_board_a',
    sourceRelPath: 'boards/dji/robomaster_board_a/support/STM32F427.svd',
  },
  {
    board: 'dm_mc02',
    sourceRelPath: 'boards/damiao/dm_mc02/support/STM32H723.svd',
  },
];

const DEFAULT_PWA_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="HAJIMI icon">
  <defs>
    <linearGradient id="bg" x1="8" y1="8" x2="120" y2="120" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#17202A"/>
      <stop offset="1" stop-color="#0A1118"/>
    </linearGradient>
    <linearGradient id="tr" x1="34" y1="30" x2="94" y2="98" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#58D5FF"/>
      <stop offset="1" stop-color="#1B8CFF"/>
    </linearGradient>
    <linearGradient id="ac" x1="34" y1="30" x2="94" y2="98" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFB94A"/>
      <stop offset="1" stop-color="#FF6B3D"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="120" height="120" rx="26" fill="url(#bg)"/>
  <path d="M36 34L44 20L52 34M76 34L84 20L92 34" fill="none" stroke="#2E4B62" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M36 36V94M92 36V94M36 65H53L60 54L68 76L75 65H92" fill="none" stroke="#EAF4FF" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M36 36V94M92 36V94M36 65H53L60 54L68 76L75 65H92" fill="none" stroke="url(#tr)" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="36" cy="36" r="7" fill="#0A1118" stroke="url(#ac)" stroke-width="3.8"/>
  <circle cx="92" cy="36" r="7" fill="#0A1118" stroke="url(#ac)" stroke-width="3.8"/>
  <circle cx="36" cy="94" r="6" fill="#58D5FF"/>
  <circle cx="92" cy="94" r="6" fill="#58D5FF"/>
  <circle cx="64" cy="65" r="5" fill="#FF8A3D"/>
</svg>
`;

/**
 * 可选「完整 SDK」离线资产目录（位于 assets/ 下）。唯一声明点：
 * 构建期据此生成 assets-manifest.json 的 fullSdkAssetFiles，Service Worker 运行时只消费该清单。
 */
const FULL_SDK_ASSET_DIRS = ['pyodide', 'zephyr-offline', 'west-wasm'];

const AUXILIARY_TOOLCHAIN_FILES = [
  'web-tree-sitter.js',
  'tree-sitter.wasm.gz',
  'tree-sitter-c.wasm.gz',
  'clang-format.wasm.gz',
  'stm32-packages.json.gz',
];

const HAJIMI_HW_BRIDGE_JS = `// SPDX-License-Identifier: Apache-2.0
(function () {
  "use strict";
  const CHANNEL_NAME = "hajimi-hw-bridge";
  const BRIDGE_ID = "bridge-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  if (typeof BroadcastChannel !== "function") return;
  const ch = new BroadcastChannel(CHANNEL_NAME);
  const hidSessions = new Map();
  const pendingPrecache = new Map();
  const pendingWorkerRpc = new Map();
  const completedHostRequests = new Set();
  const hasWebLocks = Boolean(navigator.locks && typeof navigator.locks.request === "function");
  let localHardwareLease = null;
  let localHardwareRefs = 0;

  if ("serviceWorker" in navigator && typeof navigator.serviceWorker.addEventListener === "function") {
    navigator.serviceWorker.addEventListener("message", (ev) => {
      const data = ev && ev.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "hajimi.pwa.precacheProgress") {
        const reqId = data.requestId || "";
        const pending = pendingPrecache.get(reqId);
        if (pending) resetPrecacheWatchdog(reqId);
        ch.postMessage({
          type: "host.pwaPrecacheProgress",
          id: reqId,
          jobId: data.jobId || "",
          done: Number(data.done || 0),
          total: Number(data.total || 0),
          cached: Number(data.cached || 0),
          failed: Number(data.failed || 0),
          reused: Number(data.reused || 0),
          downloaded: Number(data.downloaded || 0),
          retrying: Number(data.retrying || 0),
          currentUrl: data.currentUrl ? String(data.currentUrl) : "",
          finished: Boolean(data.finished),
          errorCode: data.errorCode ? String(data.errorCode) : "",
          error: data.error ? String(data.error) : "",
        });
        if (data.finished && reqId && pending) {
          const entry = pending;
          clearTimeout(entry.timer);
          pendingPrecache.delete(reqId);
          entry.resolve(data);
        }
        return;
      }
      if (data.type === "hajimi.pwa.clearCacheResult") {
        const rpc = pendingWorkerRpc.get(data.requestId || "");
        if (rpc) {
          pendingWorkerRpc.delete(data.requestId || "");
          clearTimeout(rpc.timer);
          rpc.resolve(data);
        }
      }
    });
  }

  let activeBanner = null;
  function clearBanner() {
    if (activeBanner) {
      activeBanner.remove();
      activeBanner = null;
    }
  }

  function resetPrecacheWatchdog(reqId) {
    const entry = pendingPrecache.get(reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (pendingPrecache.get(reqId) !== entry) return;
      pendingPrecache.delete(reqId);
      entry.reject(new Error("PWA 离线预缓存长时间无进度，已停止等待；已成功项会保留，可稍后继续。"));
    }, entry.timeoutMs);
  }

  function requestWorkerRpc(worker, type, extra, timeoutMs) {
    const requestId = "worker-rpc-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingWorkerRpc.delete(requestId);
        reject(new Error("Service Worker 未在预期时间内响应"));
      }, timeoutMs || 8000);
      pendingWorkerRpc.set(requestId, { resolve, reject, timer });
      try {
        worker.postMessage({ type, requestId, ...(extra || {}) });
      } catch (err) {
        clearTimeout(timer);
        pendingWorkerRpc.delete(requestId);
        reject(err);
      }
    });
  }

  async function withExclusiveLock(name, fn) {
    return withExclusiveLockUnless(name, fn, null);
  }

  async function withExclusiveLockUnless(name, fn, shouldSkip) {
    if (!hasWebLocks) {
      // Legacy browsers keep the previous behaviour; supported Chrome/Edge
      // always coordinate through Web Locks within this storage partition.
      return { acquired: true, value: await fn() };
    }
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (shouldSkip && shouldSkip()) return { acquired: true, skipped: true, value: null };
      const attempt = await navigator.locks.request(CHANNEL_NAME + ":" + name, { ifAvailable: true }, async (lock) => {
        if (!lock) return { acquired: false };
        return { acquired: true, value: await fn() };
      });
      if (attempt.acquired) return attempt;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return { acquired: false, timedOut: true };
  }

  function acquireHardwareLease() {
    if (!hasWebLocks) return Promise.resolve({ acquired: true });
    if (localHardwareLease) {
      localHardwareRefs++;
      return Promise.resolve({ acquired: true });
    }
    return new Promise((resolve) => {
      navigator.locks
        .request(CHANNEL_NAME + ":hardware-owner", { ifAvailable: true }, async (lock) => {
          if (!lock) {
            resolve({ acquired: false });
            return;
          }
          let releaseGate;
          const gate = new Promise((done) => { releaseGate = done; });
          localHardwareLease = { release: () => releaseGate && releaseGate() };
          localHardwareRefs = 1;
          resolve({ acquired: true });
          await gate;
        })
        .catch((err) => resolve({ acquired: false, error: err }));
    });
  }

  function releaseHardwareLease() {
    if (!localHardwareLease || localHardwareRefs <= 0) return;
    localHardwareRefs--;
    if (localHardwareRefs > 0) return;
    const lease = localHardwareLease;
    localHardwareLease = null;
    localHardwareRefs = 0;
    try { lease.release(); } catch (_) { /* ignore */ }
  }

  function showGesturePrompt(title, desc, actionLabel) {
    clearBanner();
    return new Promise((resolve, reject) => {
      const bar = document.createElement("div");
      bar.style.cssText = [
        "position:fixed",
        "top:12px",
        "left:50%",
        "transform:translateX(-50%)",
        "z-index:2147483647",
        "display:flex",
        "align-items:center",
        "gap:12px",
        "padding:10px 14px",
        "border-radius:6px",
        "background:#1f2937",
        "border:1px solid #38bdf8",
        "box-shadow:0 8px 24px rgba(0,0,0,0.45)",
        "color:#f8fafc",
        "font-family:system-ui,-apple-system,Segoe UI,sans-serif",
        "font-size:13px",
      ].join(";");
      const textWrap = document.createElement("div");
      const titleEl = document.createElement("div");
      titleEl.style.fontWeight = "600";
      titleEl.textContent = title;
      const descEl = document.createElement("div");
      descEl.style.cssText = "font-size:11.5px;color:#cbd5e1;margin-top:2px;";
      descEl.textContent = desc;
      textWrap.appendChild(titleEl);
      textWrap.appendChild(descEl);

      const okBtn = document.createElement("button");
      okBtn.textContent = actionLabel;
      okBtn.style.cssText = "background:#0e639c;color:#fff;border:none;border-radius:4px;padding:6px 12px;cursor:pointer;font-weight:600;";
      const cancelBtn = document.createElement("button");
      cancelBtn.textContent = "取消";
      cancelBtn.style.cssText = "background:#374151;color:#e5e7eb;border:none;border-radius:4px;padding:6px 10px;cursor:pointer;";

      bar.appendChild(textWrap);
      bar.appendChild(okBtn);
      bar.appendChild(cancelBtn);
      document.body.appendChild(bar);
      activeBanner = bar;

      okBtn.addEventListener("click", () => {
        clearBanner();
        resolve();
      });
      cancelBtn.addEventListener("click", () => {
        clearBanner();
        reject(new Error("用户已取消授权"));
      });
    });
  }

  async function runWithUserGesture(fn, title, desc, actionLabel) {
    try {
      return await fn();
    } catch (err) {
      const name = err && err.name ? String(err.name) : "";
      const msg = err && err.message ? String(err.message) : "";
      if (name === "SecurityError" || name === "NotAllowedError" || /user gesture/i.test(msg)) {
        await showGesturePrompt(title, desc, actionLabel);
        return await fn();
      }
      throw err;
    }
  }

  async function collectPwaStatus(includeFullSdk = true) {
    const supported = "serviceWorker" in navigator;
    let registered = false;
    let controllerActive = false;
    const cacheNames = [];
    let cachedEntries = 0;
    let expectedEntries = 0;
    let expectedTargets = [];
    let hasExplicitTargets = false;
    let extraCachedEntries = 0;
    let missingEntries = [];
    let persisted = false;
    let storageUsage = 0;
    let storageQuota = 0;
    let updateAvailable = false;

    if (supported) {
      controllerActive = Boolean(navigator.serviceWorker.controller);
      try {
        const reg =
          typeof navigator.serviceWorker.getRegistration === "function"
            ? await navigator.serviceWorker.getRegistration("./")
            : null;
        registered = Boolean(reg);
        if (reg && reg.waiting) {
          updateAvailable = true;
        }
      } catch (_) {
        registered = false;
      }
    }

    if (navigator.storage) {
      try {
        if (typeof navigator.storage.persisted === "function") {
          persisted = Boolean(await navigator.storage.persisted());
        }
        if (typeof navigator.storage.estimate === "function") {
          const est = await navigator.storage.estimate();
          storageUsage = Number((est && est.usage) || 0);
          storageQuota = Number((est && est.quota) || 0);
        }
      } catch (_) {
        // ignore storage API restrictions
      }
    }

    let expectedCacheName = "";
    try {
      const mResp = await fetch("./assets/assets-manifest.json", { cache: "no-cache" }).catch(() =>
        fetch("./assets/assets-manifest.json")
      );
      if (mResp && mResp.ok) {
        const m = await mResp.json();
        if (m && typeof m.pwaCacheName === "string" && m.pwaCacheName) {
          expectedCacheName = m.pwaCacheName;
        }
        if (m && Array.isArray(m.precacheTargets)) {
          const fullSdk = new Set(
            includeFullSdk === false && Array.isArray(m.fullSdkAssetFiles)
              ? m.fullSdkAssetFiles.map((rel) => new URL("./assets/" + String(rel).replace(/^\\/+/, ""), document.baseURI).href)
              : []
          );
          const unique = new Set();
          for (const rel of m.precacheTargets) {
            if (typeof rel !== "string" || !rel) continue;
            const url = new URL(rel, document.baseURI).href;
            if (fullSdk.has(url)) continue;
            unique.add(url);
          }
          expectedTargets = Array.from(unique);
          expectedEntries = expectedTargets.length;
          hasExplicitTargets = expectedTargets.length > 0;
        } else if (
          includeFullSdk === false &&
          m &&
          typeof m.basePrecacheTargetCount === "number" &&
          m.basePrecacheTargetCount > 0
        ) {
          expectedEntries = m.basePrecacheTargetCount;
        } else if (m && typeof m.precacheTargetCount === "number" && m.precacheTargetCount > 0) {
          expectedEntries = m.precacheTargetCount;
        } else if (m && m.fileHashes && typeof m.fileHashes === "object") {
          expectedEntries =
            Object.keys(m.fileHashes).length +
            (Array.isArray(m.precacheShellFiles) ? m.precacheShellFiles.length : 0) +
            11;
        }
      }
    } catch (_) {
      // ignore offline manifest lookup error
    }

    if (typeof caches !== "undefined" && typeof caches.keys === "function") {
      try {
        const keys = await caches.keys();
        const uniqueUrls = new Set();
        const targetKeys =
          expectedCacheName
            ? (keys.includes(expectedCacheName) ? [expectedCacheName] : [])
            : keys.filter((k) => String(k).startsWith("hajimi-ide-offline-"));
        for (const key of targetKeys) {
          cacheNames.push(key);
          try {
            const cache = await caches.open(key);
            const entries = await cache.keys();
            for (const req of entries) {
              uniqueUrls.add(req.url);
            }
          } catch (_) {
            // ignore cache read error
          }
        }
        if (hasExplicitTargets) {
          const actual = uniqueUrls;
          const expectedSet = new Set(expectedTargets);
          const missing = expectedTargets.filter((url) => !actual.has(url));
          cachedEntries = expectedTargets.length - missing.length;
          extraCachedEntries = Array.from(actual).filter((url) => !expectedSet.has(url)).length;
          missingEntries = missing.slice(0, 20);
        } else {
          cachedEntries = uniqueUrls.size;
        }
      } catch (_) {
        // ignore cache storage restrictions
      }
    }

    const coverageComplete = hasExplicitTargets
      ? expectedEntries > 0 && cachedEntries === expectedEntries
      : expectedEntries > 0
        ? cachedEntries >= expectedEntries
        : cachedEntries >= 10;
    const offlineReady = controllerActive && coverageComplete;

    return {
      supported,
      registered,
      controllerActive,
      offlineReady,
      cacheNames,
      cachedEntries,
      expectedEntries,
      extraCachedEntries,
      missingEntries,
      missingEntriesCount: hasExplicitTargets ? expectedEntries - cachedEntries : 0,
      coverageComplete,
      persisted,
      storageUsage,
      storageQuota,
      updateAvailable: updateAvailable || Boolean(window.__HAJIMI_UPDATE_AVAILABLE__),
      buildCommit: typeof window.__HAJIMI_BUILD_COMMIT__ === "string" ? window.__HAJIMI_BUILD_COMMIT__ : "",
    };
  }

  ch.addEventListener("message", async (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if ((msg.type === "host.pwaClearCacheResult" || msg.type === "host.pwaPrecacheResult") && msg.id) {
      completedHostRequests.add(msg.id);
      if (completedHostRequests.size > 100) {
        const oldest = completedHostRequests.values().next().value;
        completedHostRequests.delete(oldest);
      }
      return;
    }

    if (msg.type === "usb.list") {
      try {
        if (!navigator.usb || typeof navigator.usb.getDevices !== "function") {
          throw new Error("当前浏览器不支持 WebUSB，请使用 Chrome 或 Edge。");
        }
        const rawDevices = await navigator.usb.getDevices();
        const filters = Array.isArray(msg.filters) && msg.filters.length > 0 ? msg.filters : null;
        const matched = filters
          ? rawDevices.filter((d) =>
              filters.some(
                (f) =>
                  (f.vendorId === undefined || d.vendorId === f.vendorId) &&
                  (f.productId === undefined || d.productId === f.productId)
              )
            )
          : rawDevices;
        const devices = matched.map((d) => ({
          vendorId: typeof d.vendorId === "number" ? d.vendorId : 0,
          productId: typeof d.productId === "number" ? d.productId : 0,
          serialNumber: d.serialNumber ? String(d.serialNumber) : "",
          productName: d.productName ? String(d.productName) : "",
          manufacturerName: d.manufacturerName ? String(d.manufacturerName) : "",
          opened: Boolean(d.opened),
        }));
        ch.postMessage({ type: "usb.listed", id: msg.id, ok: true, devices });
      } catch (err) {
        ch.postMessage({
          type: "usb.listed",
          id: msg.id,
          ok: false,
          devices: [],
          error: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.type === "usb.authorize") {
      try {
        if (!navigator.usb || typeof navigator.usb.requestDevice !== "function") {
          throw new Error("当前浏览器不支持 WebUSB，请使用 Chrome 或 Edge。");
        }
        const chosen = await runWithUserGesture(
          () => navigator.usb.requestDevice({ filters: msg.filters || [] }),
          "需要授权连接 USB 调试器",
          "请在浏览器弹窗中选择 " + (msg.label || "ST-Link") + " 调试接口。",
          "授权连接"
        );
        ch.postMessage({
          type: "usb.authorized",
          id: msg.id,
          ok: true,
          serialNumber: chosen && chosen.serialNumber ? chosen.serialNumber : "",
          productId: chosen && typeof chosen.productId === "number" ? chosen.productId : 0,
        });
      } catch (err) {
        ch.postMessage({
          type: "usb.authorized",
          id: msg.id,
          ok: false,
          error: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.type === "hid.list") {
      try {
        if (!navigator.hid || typeof navigator.hid.getDevices !== "function") {
          throw new Error("当前浏览器不支持 WebHID，请使用 Chrome 或 Edge。");
        }
        const rawDevices = await navigator.hid.getDevices();
        const devices = rawDevices.map((d, index) => ({
          index,
          vendorId: typeof d.vendorId === "number" ? d.vendorId : 0,
          productId: typeof d.productId === "number" ? d.productId : 0,
          productName: d.productName ? String(d.productName) : "",
          opened: Boolean(d.opened),
        }));
        ch.postMessage({ type: "hid.listed", id: msg.id, ok: true, devices });
      } catch (err) {
        ch.postMessage({
          type: "hid.listed",
          id: msg.id,
          ok: false,
          devices: [],
          error: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.type === "hid.open") {
      let hardwareLeaseOwned = false;
      try {
        if (!navigator.hid || typeof navigator.hid.requestDevice !== "function") {
          throw new Error("当前浏览器不支持 WebHID，请使用 Chrome 或 Edge。");
        }
        let dev = null;
        const forceChooser = Boolean(msg.forceChooser);
        const preferredIndex =
          typeof msg.preferredIndex === "number" && Number.isInteger(msg.preferredIndex) && msg.preferredIndex >= 0
            ? msg.preferredIndex
            : null;
        const preferredProductName =
          typeof msg.preferredProductName === "string" && msg.preferredProductName.trim().length > 0
            ? msg.preferredProductName.trim()
            : "";

        if (!forceChooser && typeof navigator.hid.getDevices === "function") {
          const existing = await navigator.hid.getDevices();
          if (preferredIndex !== null && preferredIndex < existing.length) {
            dev = existing[preferredIndex];
          } else if (preferredProductName) {
            const upper = preferredProductName.toUpperCase();
            dev =
              existing.find((d) => String(d.productName || "") === preferredProductName) ||
              existing.find((d) => String(d.productName || "").toUpperCase().includes(upper)) ||
              null;
          } else {
            const dapCandidates = existing.filter((d) =>
              String(d.productName || "").toUpperCase().includes("CMSIS-DAP")
            );
            if (dapCandidates.length === 1) {
              dev = dapCandidates[0];
            } else if (dapCandidates.length === 0 && existing.length === 1) {
              dev = existing[0];
            }
            // When 2+ probes are authorized without explicit preference, fall through to chooser
            // to avoid blindly connecting to the wrong board.
          }
        }
        if (!dev) {
          const list = await runWithUserGesture(
            () => navigator.hid.requestDevice({ filters: msg.filters || [{ usagePage: 0xff00 }] }),
            "需要授权连接 CMSIS-DAP (WebHID)",
            "请在浏览器弹窗中选择免驱 CMSIS-DAP 调试器。",
            "授权连接"
          );
          dev = (list && list[0]) || null;
        }
        if (!dev) throw new Error("未选择任何 CMSIS-DAP 设备");
        const lease = await acquireHardwareLease();
        if (!lease.acquired) {
          const busy = new Error("调试探针正在被另一个 HAJIMI 窗口使用，请先在该窗口释放探针。");
          busy.code = "HARDWARE_BUSY";
          throw busy;
        }
        hardwareLeaseOwned = true;
        if (!dev.opened) await dev.open();
        const listener = (iev) => {
          const src = new Uint8Array(iev.data.buffer, iev.data.byteOffset, iev.data.byteLength);
          const copy = new Uint8Array(src);
          ch.postMessage({ type: "hid.input", sessionId: msg.sessionId, reportId: iev.reportId, data: copy });
        };
        dev.addEventListener("inputreport", listener);
        hidSessions.set(msg.sessionId, { dev, listener, ownsLease: true });
        hardwareLeaseOwned = false;
        ch.postMessage({
          type: "hid.opened",
          id: msg.id,
          ok: true,
          vendorId: dev.vendorId,
          productId: dev.productId,
          productName: dev.productName || "CMSIS-DAP",
        });
      } catch (err) {
        if (hardwareLeaseOwned) releaseHardwareLease();
        ch.postMessage({
          type: "hid.opened",
          id: msg.id,
          ok: false,
          error: err && err.message ? err.message : String(err),
          ...(err && err.code ? { errorCode: String(err.code) } : {}),
        });
      }
      return;
    }

    if (msg.type === "hid.send") {
      const s = hidSessions.get(msg.sessionId);
      if (s && s.dev && s.dev.opened) {
        try {
          await s.dev.sendReport(msg.reportId || 0, msg.data);
        } catch (_) { /* ignore */ }
      }
      return;
    }

    if (msg.type === "hid.close") {
      const s = hidSessions.get(msg.sessionId);
      hidSessions.delete(msg.sessionId);
      if (s) {
        try { s.dev.removeEventListener("inputreport", s.listener); } catch (_) { /* ignore */ }
        try {
          if (s.dev.opened) {
            await Promise.race([
              s.dev.close().catch(() => {}),
              new Promise((resolve) => setTimeout(resolve, 800)),
            ]);
          }
        } catch (_) { /* ignore */ }
        if (s.ownsLease) releaseHardwareLease();
      }
      if (msg.id) {
        ch.postMessage({ type: "hid.closed", id: msg.id, ok: true });
      }
      return;
    }

    if (msg.type === "hw.releaseAll") {
      const withTimeout = (p, ms) =>
        Promise.race([
          Promise.resolve(p).catch(() => undefined),
          new Promise((resolve) => setTimeout(() => resolve(undefined), ms)),
        ]);
      let closedHidSessions = 0;
      let closedUsb = 0;
      let closedHid = 0;
      let remainingOpened = 0;

      // 1. Force close all bridged WebHID sessions
      for (const [sid, s] of Array.from(hidSessions.entries())) {
        hidSessions.delete(sid);
        try { s.dev.removeEventListener("inputreport", s.listener); } catch (_) { /* ignore */ }
        try {
          if (s.dev && s.dev.opened) {
            await withTimeout(s.dev.close(), 800);
          }
          closedHidSessions++;
        } catch (_) { /* ignore */ }
        if (s.ownsLease) releaseHardwareLease();
      }

      // 2. Sweep any opened WebUSB devices held in main window context (releaseInterface first, then close)
      try {
        if (navigator.usb && typeof navigator.usb.getDevices === "function") {
          const usbDevs = await navigator.usb.getDevices();
          for (const d of usbDevs) {
            if (!d.opened) continue;
            const ifaces = (d.configuration && Array.isArray(d.configuration.interfaces))
              ? d.configuration.interfaces
              : [];
            for (const iface of ifaces) {
              if (iface && iface.claimed !== false && typeof d.releaseInterface === "function") {
                await withTimeout(d.releaseInterface(iface.interfaceNumber), 400);
              }
            }
            await withTimeout(d.close(), 800);
            closedUsb++;
          }
          const postUsb = await navigator.usb.getDevices();
          remainingOpened += postUsb.filter((d) => d.opened).length;
        }
      } catch (_) { /* ignore */ }

      // 3. Sweep any opened WebHID devices held in main window context
      try {
        if (navigator.hid && typeof navigator.hid.getDevices === "function") {
          const hidDevs = await navigator.hid.getDevices();
          for (const d of hidDevs) {
            if (!d.opened) continue;
            await withTimeout(d.close(), 800);
            closedHid++;
          }
          const postHid = await navigator.hid.getDevices();
          remainingOpened += postHid.filter((d) => d.opened).length;
        }
      } catch (_) { /* ignore */ }

      ch.postMessage({
        type: "hw.releasedAll",
        id: msg.id,
        ok: true,
        closedHidSessions,
        closedUsb,
        closedHid,
        remainingOpened,
      });
      return;
    }

    if (msg.type === "host.getUrlSearch") {
      const pwa = await collectPwaStatus().catch(() => ({
        offlineReady: false,
        cachedEntries: 0,
        expectedEntries: 0,
        persisted: false,
        updateAvailable: false,
      }));
      ch.postMessage({
        type: "host.urlSearch",
        id: msg.id,
        ok: true,
        search: window.location.search || "",
        href: window.location.href || "",
        offlineReady: Boolean(pwa.offlineReady),
        cachedEntries: Number(pwa.cachedEntries || 0),
        expectedEntries: Number(pwa.expectedEntries || 0),
        persisted: Boolean(pwa.persisted),
        updateAvailable: Boolean(pwa.updateAvailable),
      });
      return;
    }

    if (msg.type === "host.pwaStatus") {
      try {
        const status = await collectPwaStatus(msg.includeFullSdk !== false);
        ch.postMessage({
          type: "host.pwaStatusResult",
          id: msg.id,
          ok: true,
          ...status,
        });
      } catch (err) {
        ch.postMessage({
          type: "host.pwaStatusResult",
          id: msg.id,
          ok: false,
          supported: "serviceWorker" in navigator,
          registered: false,
          offlineReady: false,
          cacheNames: [],
          cachedEntries: 0,
          error: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.type === "host.pwaClearCache") {
      try {
        const coordinated = await withExclusiveLockUnless("pwa-clear-cache", async () => {
          let deletedCaches = 0;
          let deleteError = "";
          let deleteErrorCode = "";
          let reg = null;
          if ("serviceWorker" in navigator && typeof navigator.serviceWorker.getRegistration === "function") {
            reg = await navigator.serviceWorker.getRegistration("./");
          }
          const worker =
            "serviceWorker" in navigator ? navigator.serviceWorker.controller || (reg && reg.active) : null;
          if (worker) {
            try {
              const swResult = await requestWorkerRpc(worker, "hajimi.pwa.clearCache", {}, 6000);
              deletedCaches = Number(swResult.deletedCaches || 0);
              if (!swResult.ok) {
                deleteError = String(swResult.error || "离线缓存清理失败");
                deleteErrorCode = String(swResult.errorCode || "CACHE_CLEAR_FAILED");
              }
            } catch (_) {
              // Older service workers do not implement the maintenance RPC.
              // Fall back to the old CacheStorage deletion path.
              const keys = await caches.keys();
              for (const key of keys) {
                if (!String(key).startsWith("hajimi-ide-offline-")) continue;
                if (await caches.delete(key)) deletedCaches++;
              }
            }
          } else if (typeof caches !== "undefined" && typeof caches.keys === "function") {
            const keys = await caches.keys();
            for (const key of keys) {
              if (!String(key).startsWith("hajimi-ide-offline-")) continue;
              if (await caches.delete(key)) deletedCaches++;
            }
          }
          if (deleteError) {
            return { ok: false, deletedCaches, error: deleteError, errorCode: deleteErrorCode };
          }
          let unregistered = false;
          if (msg.unregister && reg) {
            unregistered = Boolean(await reg.unregister().catch(() => false));
          }
          return { ok: true, deletedCaches, unregistered };
        }, () => completedHostRequests.has(msg.id));
        // Every window receives the broadcast; only the Web Lock owner sends
        // the result, so callers never see duplicate results or duplicate deletes.
        if (coordinated.acquired && !coordinated.skipped) {
          ch.postMessage({
            type: "host.pwaClearCacheResult",
            id: msg.id,
            ...coordinated.value,
          });
          completedHostRequests.add(msg.id);
        } else if (coordinated.timedOut) {
          ch.postMessage({
            type: "host.pwaClearCacheResult",
            id: msg.id,
            ok: false,
            deletedCaches: 0,
            error: "等待其它窗口释放缓存维护锁超时，请稍后重试。",
          });
        }
      } catch (err) {
        ch.postMessage({
          type: "host.pwaClearCacheResult",
          id: msg.id,
          ok: false,
          deletedCaches: 0,
          error: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.type === "host.pwaApplyUpdate") {
      try {
        if ("serviceWorker" in navigator && typeof navigator.serviceWorker.getRegistration === "function") {
          const reg = await navigator.serviceWorker.getRegistration("./");
          if (reg && reg.waiting) {
            await new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                navigator.serviceWorker.removeEventListener("controllerchange", onChange);
                reject(new Error("等待新版 Service Worker 接管超时，可稍后重试"));
              }, 8000);
              function onChange() {
                clearTimeout(timer);
                resolve();
              }
              navigator.serviceWorker.addEventListener("controllerchange", onChange, { once: true });
              reg.waiting.postMessage({ type: "hajimi.pwa.skipWaiting", protocolVersion: 2 });
            });
            ch.postMessage({ type: "host.pwaApplyUpdateResult", id: msg.id, ok: true, reloading: true });
            window.location.reload();
            return;
          }
        }
        window.location.reload();
        ch.postMessage({ type: "host.pwaApplyUpdateResult", id: msg.id, ok: true, reloading: true });
      } catch (err) {
        ch.postMessage({
          type: "host.pwaApplyUpdateResult",
          id: msg.id,
          ok: false,
          error: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.type === "host.pwaPrecache") {
      try {
        if (!("serviceWorker" in navigator) || typeof navigator.serviceWorker.register !== "function") {
          throw new Error("当前浏览器不支持 Service Worker 离线缓存。");
        }
        let persisted = false;
        if (navigator.storage && typeof navigator.storage.persist === "function") {
          try {
            persisted = Boolean(await navigator.storage.persist());
          } catch (_) {
            persisted = false;
          }
        }
        let reg = await navigator.serviceWorker.getRegistration("./");
        if (!reg) {
          reg = await navigator.serviceWorker.register("./sw-offline.js", { scope: "./" });
        }
        try {
          await navigator.serviceWorker.ready;
        } catch (_) {
          // fall back to active/installing worker if ready rejects
        }
        const worker = navigator.serviceWorker.controller || (reg && (reg.active || reg.waiting || reg.installing));
        if (!worker) {
          throw new Error("离线 Service Worker 尚未就绪，请稍后重试。");
        }
        const reqId = msg.id || ("pwa-" + Date.now());
        const timeoutMs = typeof msg.timeoutMs === "number" && msg.timeoutMs > 0 ? msg.timeoutMs : 240000;
        const finalProgress = await new Promise((resolve, reject) => {
          const entry = { resolve, reject, timer: undefined, timeoutMs };
          pendingPrecache.set(reqId, entry);
          resetPrecacheWatchdog(reqId);
          worker.postMessage({
            type: "hajimi.pwa.precacheAll",
            requestId: reqId,
            bridgeId: BRIDGE_ID,
            force: Boolean(msg.force),
            includeFullSdk: msg.includeFullSdk !== false,
            urls: Array.isArray(msg.urls) ? msg.urls : undefined,
          });
        });
        const doneCount = Number(finalProgress.done || 0);
        const totalCount = Number(finalProgress.total || 0);
        const cachedCount = Number(finalProgress.cached || 0);
        const failedCount = Number(finalProgress.failed || 0);
        const reusedCount = Number(finalProgress.reused || 0);
        const downloadedCount = Number(finalProgress.downloaded || 0);
        const jobError = finalProgress.error ? String(finalProgress.error) : "";
        const allOk = failedCount === 0 && totalCount > 0 && cachedCount >= totalCount;
        ch.postMessage({
          type: "host.pwaPrecacheResult",
          id: msg.id,
          ok: allOk,
          partial: failedCount > 0 && cachedCount > 0,
          done: doneCount,
          total: totalCount,
          cached: cachedCount,
          failed: failedCount,
          reused: reusedCount,
          downloaded: downloadedCount,
          jobId: finalProgress.jobId ? String(finalProgress.jobId) : "",
          cacheName: finalProgress.cacheName ? String(finalProgress.cacheName) : "",
          errorCode: finalProgress.errorCode ? String(finalProgress.errorCode) : "",
          failedItems: Array.isArray(finalProgress.failedItems) ? finalProgress.failedItems.slice(0, 20) : [],
          persisted,
          ...(failedCount > 0 || jobError
            ? { error: jobError || failedCount + " 项离线资源下载失败" }
            : {}),
        });
      } catch (err) {
        ch.postMessage({
          type: "host.pwaPrecacheResult",
          id: msg.id,
          ok: false,
          error: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.type === "fs.pickDirectory") {
      try {
        if (typeof window.showDirectoryPicker !== "function") {
          throw new Error("当前浏览器不支持 showDirectoryPicker，请使用桌面版 Chrome 或 Edge。");
        }
        const handle = await runWithUserGesture(
          () => window.showDirectoryPicker({ mode: "readwrite" }),
          "选择本地代码目录",
          "将使用 File System Access API 直接读写本地项目目录。",
          "选择本地文件夹"
        );
        ch.postMessage({ type: "fs.pickedDirectory", id: msg.id, ok: true, handle });
      } catch (err) {
        ch.postMessage({
          type: "fs.pickedDirectory",
          id: msg.id,
          ok: false,
          error: err && err.message ? err.message : String(err),
        });
      }
    }
  });
})();
`;

function buildPwaManifest(outDir) {
  const icons = [
    {
      src: './assets/icon.svg',
      sizes: 'any',
      type: 'image/svg+xml',
      purpose: 'any maskable',
    },
  ];
  if (!outDir || fs.existsSync(path.join(outDir, 'assets', 'icon-192.png'))) {
    icons.push({
      src: './assets/icon-192.png',
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any maskable',
    });
  }
  if (!outDir || fs.existsSync(path.join(outDir, 'assets', 'icon-512.png'))) {
    icons.push({
      src: './assets/icon-512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any maskable',
    });
  }
  return {
    name: 'HAJIMI Web IDE',
    short_name: 'HAJIMI',
    description: 'Hostless AI-native JTAG & Inspection Mambo IDE for Zephyr & RoboMaster',
    start_url: './',
    scope: './',
    display: 'standalone',
    theme_color: '#1e1e1e',
    background_color: '#1e1e1e',
    icons,
  };
}

function renderOfflineServiceWorkerJs(buildVersion, options = {}) {
  const safeVersion = String(buildVersion || 'dev').replace(/[^a-zA-Z0-9._-]/g, '-');
  const templatePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pwa', 'sw-offline.template.js');
  const coreShellUrls = Array.isArray(options.coreShellUrls) ? options.coreShellUrls : [
    "./",
    "./index.html",
    "./manifest.webmanifest",
    "./assets/icon.svg",
    "./assets/icon-192.png",
    "./assets/icon-512.png",
    "./hajimi-hw-bridge.js",
    "./webmcp-host-shim.js",
    "./assets-manifest.json",
    "./assets/assets-manifest.json",
    "./assets/sdk/index.json",
  ];
  const precacheConfig = {
    concurrency: 4,
    maxAttempts: 3,
    itemTimeoutMs: 180000,
    retryBaseDelayMs: 500,
    ...(options.precacheConfig || {}),
  };
  return fs
    .readFileSync(templatePath, 'utf8')
    .replace('__HAJIMI_BUILD_VERSION__', JSON.stringify(safeVersion))
    .replace('__HAJIMI_CORE_SHELL_URLS__', JSON.stringify(coreShellUrls))
    .replace('__HAJIMI_PRECACHE_CONFIG__', JSON.stringify(precacheConfig));
}

function buildServiceWorkerRegistrationCode() {
  const templatePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pwa', 'update-client.template.js');
  return fs.readFileSync(templatePath, 'utf8').trimEnd();
}

const WEBMCP_HOST_SHIM_JS = `// SPDX-License-Identifier: Apache-2.0
(function () {
  "use strict";
  const CHANNEL_NAME = "hajimi-mcp";
  const RPC_TIMEOUT_MS = 15000;
  const tools = new Map();
  const pending = new Map();
  let seq = 0;

  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL_NAME) : null;

  function post(msg) {
    if (channel) channel.postMessage(msg);
  }

  function invokeRemote(name, args) {
    if (!channel) return Promise.reject(new Error("BroadcastChannel unavailable"));
    const id = "mcp-" + Date.now() + "-" + (++seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("WebMCP tool call timed out: " + name));
      }, RPC_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      post({ type: "tool.call", id, name, args: args || {} });
    });
  }

  function registerLocalTool(def) {
    if (!def || !def.name) return;
    tools.set(def.name, {
      name: def.name,
      description: def.description || "",
      inputSchema: def.inputSchema || { type: "object", properties: {} },
      execute: typeof def.execute === "function" ? def.execute : (args) => invokeRemote(def.name, args),
    });
  }

  if (channel) {
    channel.addEventListener("message", (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "tools.sync" && Array.isArray(msg.tools)) {
        for (const t of msg.tools) {
          registerLocalTool({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          });
        }
      } else if (msg.type === "tool.register" && msg.tool) {
        registerLocalTool(msg.tool);
      } else if (msg.type === "tool.unregister" && msg.name) {
        tools.delete(msg.name);
      } else if (msg.type === "tool.result" && msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        clearTimeout(entry.timer);
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(String(msg.error)));
        else entry.resolve(msg.result);
      }
    });
    post({ type: "host.ready" });
  }

  const existing = navigator.modelContext || {};
  const shim = {
    registerTool(def) {
      registerLocalTool(def);
      if (typeof existing.registerTool === "function") {
        try { existing.registerTool(def); } catch (_) { /* ignore host mismatch */ }
      }
    },
    provideContext(ctx) {
      if (ctx && Array.isArray(ctx.tools)) {
        for (const t of ctx.tools) registerLocalTool(t);
      }
      if (typeof existing.provideContext === "function") {
        try { existing.provideContext(ctx); } catch (_) { /* ignore host mismatch */ }
      }
    },
    listTools() {
      return Array.from(tools.values()).map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema,
      }));
    },
    async callTool(name, args) {
      const entry = tools.get(name);
      if (!entry) return invokeRemote(name, args);
      return entry.execute(args || {});
    },
  };

  try {
    Object.defineProperty(navigator, "modelContext", {
      value: shim,
      configurable: true,
      writable: true,
    });
  } catch (_) {
    window.__HAJIMI_WEBMCP__ = shim;
  }
})();
`;

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      args[token.slice(2, eq)] = token.slice(eq + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[token.slice(2)] = argv[++i];
    } else {
      args[token.slice(2)] = 'true';
    }
  }
  return args;
}

const EXT_SKIP_DIRS = new Set(['node_modules', 'src', 'tests', 'scripts', '.vscode', '.git']);

function copyDirRecursive(src, dst, skipDirs) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipDirs && ent.isDirectory() && skipDirs.has(ent.name)) continue;
    const srcPath = path.join(src, ent.name);
    const dstPath = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyDirRecursive(srcPath, dstPath, skipDirs);
    } else if (ent.isSymbolicLink()) {
      const target = fs.readlinkSync(srcPath);
      fs.symlinkSync(target, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function readExtensionId(extDir, fallback) {
  const pkgPath = path.join(extDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`Missing extension package.json: ${pkgPath}`);
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (pkg.publisher && pkg.name) return `${pkg.publisher}.${pkg.name}`;
  return fallback;
}

function detectRepoCommit(repoRoot) {
  try {
    return execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function buildWorkspaceSeed(repoRoot, outFile, siteCommit) {
  const files = {};
  const rootResolved = path.resolve(repoRoot);

  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (SEED_EXCLUDED_DIRS.has(ent.name)) continue;
        // Skip tools/mambo-ide/.pages-dist explicitly if nested
        const relDir = path.relative(rootResolved, path.join(dir, ent.name)).split(path.sep).join('/');
        if (relDir === 'tools/mambo-ide/.pages-dist' || relDir.startsWith('tools/mambo-ide/.pages-dist/')) {
          continue;
        }
        walk(path.join(dir, ent.name));
      } else if (ent.isFile()) {
        const full = path.join(dir, ent.name);
        const ext = path.extname(ent.name);
        // Never bundle raw CMSIS-SVD files into workspace-seed.json.gz; they are
        // packaged separately as per-board gzipped assets under svd/<board>.svd.gz.
        if (ext.toLowerCase() === '.svd') continue;
        if (!SEED_ALLOWED_NAMES.has(ent.name) && !SEED_ALLOWED_EXTS.has(ext)) continue;
        const stat = fs.statSync(full);
        if (stat.size > MAX_SEED_SINGLE_FILE_BYTES) continue;
        const rel = path.relative(rootResolved, full).split(path.sep).join('/');
        files[rel] = fs.readFileSync(full, 'utf8');
      }
    }
  }

  walk(rootResolved);
  const sorted = {};
  for (const key of Object.keys(files).sort()) {
    const content = files[key];
    sorted[key] = { content, sha: sha256Buffer(Buffer.from(content, 'utf8')) };
  }

  const seed = {
    schemaVersion: 1,
    commit: siteCommit || detectRepoCommit(rootResolved),
    fileCount: Object.keys(sorted).length,
    files: sorted,
  };
  const payload = Buffer.from(JSON.stringify(seed), 'utf8');
  const gz = zlib.gzipSync(payload, { level: 9, mtime: 0 });
  if (gz.length >= MAX_STATIC_FILE_BYTES) {
    throw new Error(`workspace-seed.json.gz exceeds 25 MB limit (${(gz.length / 1024 / 1024).toFixed(2)} MB)`);
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, gz);
  return { fileCount: seed.fileCount, size: gz.length, commit: seed.commit };
}

function buildRuntimeBootstrapScript(extMeta) {
  return `<script>
(function () {
  "use strict";
  const baseUrl = new URL(".", window.location.href);
  const basePath = baseUrl.pathname.replace(/\\/+$/, "");
  const extPaths = [
    { path: basePath + "/extensions/serial-plotter-vscode", id: ${JSON.stringify(extMeta.plotterId)} },
    { path: basePath + "/extensions/hajimi-vscode", id: ${JSON.stringify(extMeta.mamboId)} }
  ];
  window.__HAJIMI_BUILD_COMMIT__ = ${JSON.stringify(extMeta.buildCommit || '')};
  window.__HAJIMI_IDE_CONFIG__ = {
    baseUrl: baseUrl.href,
    additionalBuiltinExtensions: extPaths.map(function (e) {
      return {
        scheme: baseUrl.protocol.replace(":", ""),
        authority: baseUrl.host,
        path: e.path
      };
    })
  };

  // Patch workbench configuration meta tag dynamically for subpath deployments (e.g. GitHub Pages)
  const cfgMeta = document.getElementById("vscode-workbench-web-configuration");
  if (cfgMeta) {
    try {
      const cfg = JSON.parse(cfgMeta.getAttribute("data-settings") || "{}");
      cfg.additionalBuiltinExtensions = window.__HAJIMI_IDE_CONFIG__.additionalBuiltinExtensions;
      cfgMeta.setAttribute("data-settings", JSON.stringify(cfg));
    } catch (_) { /* keep static fallback */ }
  }
})();
</script>
<script src="./webmcp-host-shim.js"></script>
<script src="./hajimi-hw-bridge.js"></script>`;
}

const AI_AGENT_DISCOVERY_HEAD_TAGS = [
  '  <meta name="description" content="HAJIMI Web IDE (Hostless AI-native JTAG &amp; Inspection Mambo IDE): browser-native STM32/Zephyr IDE with 37 MCP tools. AI agent connection guide: ./ai-connect.txt and ./llms.txt" />',
  '  <link rel="alternate" type="text/plain" title="AI Agent Connection Guide" href="./ai-connect.txt" />',
  '  <link rel="alternate" type="text/plain" title="LLMs Guide" href="./llms.txt" />',
  '  <script type="application/ld+json">',
  '  {',
  '    "@context": "https://schema.org",',
  '    "@type": "SoftwareApplication",',
  '    "name": "HAJIMI Web IDE",',
  '    "applicationCategory": "DeveloperApplication",',
  '    "operatingSystem": "Web",',
  '    "url": "https://captainkaz.github.io/hajimi/",',
  '    "codeRepository": "https://github.com/CaptainKAZ/hajimi",',
  '    "description": "Hostless AI-native JTAG & Inspection Mambo IDE for STM32 / Zephyr RTOS with 37 MCP tools (build, flash, Web GDB console, Live Watch CSV, PerfettoSQL).",',
  '    "additionalProperty": [',
  '      { "@type": "PropertyValue", "name": "aiConnectGuide", "value": "https://captainkaz.github.io/hajimi/ai-connect.txt" },',
  '      { "@type": "PropertyValue", "name": "llmsTxt", "value": "https://captainkaz.github.io/hajimi/llms.txt" },',
  '      { "@type": "PropertyValue", "name": "mcpStdioCommand", "value": "node packages/cli/dist/cli.js mcp --host 127.0.0.1 --port 17890" },',
  '      { "@type": "PropertyValue", "name": "mcpLoopbackWs", "value": "ws://127.0.0.1:17890" },',
  '      { "@type": "PropertyValue", "name": "webMcpApi", "value": "navigator.modelContext" },',
  '      { "@type": "PropertyValue", "name": "mcpToolCount", "value": 37 }',
  '    ]',
  '  }',
  '  </script>',
].join('\n');

const AI_AGENT_DISCOVERY_NOSCRIPT_HTML = [
  '  <noscript>',
  '    <main style="max-width:760px;margin:32px auto;padding:20px;line-height:1.6;color:#e2e8f0;background:#1e1e1e;font-family:system-ui,-apple-system,Segoe UI,sans-serif;">',
  '      <h1>HAJIMI Web IDE (Hostless AI-native JTAG &amp; Inspection Mambo IDE)</h1>',
  '      <p>Browser-native STM32 / Zephyr RTOS IDE with in-browser Wasm LLVM/Clang, WebUSB ST-Link / WebHID CMSIS-DAP flashing, Web GDB, Live Watch, ARES Plotter, and offline Perfetto UI.</p>',
  '      <h2>AI Agent Connection Reference (37 MCP Tools)</h2>',
  '      <ul>',
  '        <li>Plain-text AI connection guide: <a href="./ai-connect.txt">https://captainkaz.github.io/hajimi/ai-connect.txt</a> (mirror: <a href="./llms.txt">./llms.txt</a>)</li>',
  '        <li>Local stdio MCP bridge: <code>npx -y https://github.com/CaptainKAZ/hajimi/releases/download/vscode-ext-latest/hajimi-cli.tgz mcp --host 127.0.0.1 --port 17890</code> (or from source checkout: <code>npm ci &amp;&amp; npm run build:cli &amp;&amp; node packages/cli/dist/cli.js mcp --host 127.0.0.1 --port 17890</code>; browser tab auto-connects to <code>ws://127.0.0.1:17890</code>)</li>',
  '        <li>In-browser WebMCP API: <code>navigator.modelContext.listTools()</code> / <code>navigator.modelContext.callTool(name, args)</code></li>',
  '        <li>Source repository: <a href="https://github.com/CaptainKAZ/hajimi">https://github.com/CaptainKAZ/hajimi</a></li>',
  '      </ul>',
  '      <p>Enable JavaScript in Chrome or Edge to launch the interactive VS Code Web workbench.</p>',
  '    </main>',
  '  </noscript>',
].join('\n');

function renderStandaloneIndexHtml(extMeta) {
  const plotterDir = extMeta.plotterDir || 'serial-plotter-vscode';
  const mamboDir = extMeta.mamboDir || 'hajimi-vscode';
  const vscodeVersion = extMeta.vscodeVersion || '1.151.1';
  const bootstrap = buildRuntimeBootstrapScript(extMeta);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-title" content="HAJIMI Web IDE" />
  <meta name="theme-color" content="#1e1e1e" />
  <title>HAJIMI Web IDE</title>
${AI_AGENT_DISCOVERY_HEAD_TAGS}
  <link rel="icon" href="./assets/icon.svg" type="image/svg+xml" />
  <link rel="alternate icon" href="./assets/icon-192.png" type="image/png" sizes="192x192" />
  <link rel="apple-touch-icon" href="./assets/icon-192.png" />
  <link rel="manifest" href="./manifest.webmanifest" />
  <link rel="stylesheet" href="./out/vs/workbench/workbench.web.main.internal.css" />
  <link rel="modulepreload" href="./out/vs/workbench/workbench.web.main.internal.js" />
  <link rel="preload" href="./extensions/${mamboDir}/dist/web/extension.js" as="fetch" crossorigin fetchpriority="low" />
  <link rel="preload" href="./assets/workspace-seed.json.gz" as="fetch" crossorigin fetchpriority="low" />
  <style>
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #1e1e1e;
      color: #cccccc;
      font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    }
    #hajimi-boot-splash {
      position: fixed;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      background: #1e1e1e;
      z-index: 999999;
      transition: opacity 180ms ease;
    }
    #hajimi-boot-splash.hidden {
      opacity: 0;
      pointer-events: none;
    }
    #hajimi-boot-splash h1 { font-size: 16px; margin: 0; font-weight: 600; color: #e2e8f0; }
    #hajimi-boot-splash p { font-size: 12px; margin: 0; color: #94a3b8; }
  </style>
${bootstrap}
</head>
<body>
  <div id="hajimi-boot-splash">
    <h1>HAJIMI Web IDE</h1>
    <p id="hajimi-boot-status">Loading VS Code Web workbench...</p>
  </div>
${AI_AGENT_DISCOVERY_NOSCRIPT_HTML}
  <script src="./out/nls.messages.js"></script>
  <script>
  (function () {
    const statusEl = document.getElementById('hajimi-boot-status');
    const setStatus = (msg) => { if (statusEl) statusEl.textContent = msg; };

${buildServiceWorkerRegistrationCode()}

    function bootWorkbench() {
      const base = new URL('.', window.location.href);
      globalThis._VSCODE_FILE_ROOT = new URL('./out/', base).toString();
      window.__HAJIMI_SITE_ROOT__ = base.toString();
      setStatus('Loading VS Code Web workbench...');

      const script = document.createElement('script');
      script.type = 'module';
      script.textContent = [
        "import { create, URI } from './out/vs/workbench/workbench.web.main.internal.js';",
        "const siteBase = new URL('.', window.location.href);",
        "const plotterUrl = new URL('./extensions/${plotterDir}', siteBase).toString();",
        "const mamboUrl = new URL('./extensions/${mamboDir}', siteBase).toString();",
        "const splash = document.getElementById('hajimi-boot-splash');",
        "try {",
        "  await create(document.body, {",
        "    workspaceProvider: {",
        "      workspace: { folderUri: URI.from({ scheme: 'hajimi-fs', path: '/mambo' }) },",
        "      trusted: true,",
        "      open: async () => true,",
        "    },",
        "    additionalBuiltinExtensions: [URI.parse(plotterUrl), URI.parse(mamboUrl)],",
        "    productConfiguration: {",
        "      nameShort: 'HAJIMI Web IDE',",
        "      nameLong: 'HAJIMI Web IDE',",
        "      applicationName: 'hajimi-web',",
        "      dataFolderName: '.hajimi-web',",
        "      version: '${vscodeVersion}',",
        "      quality: 'stable',",
        "      webEndpointUrlTemplate: siteBase.toString().replace(/[/]+$/, ''),",
        "      webviewContentExternalBaseUrlTemplate: siteBase.toString().replace(/[/]+$/, '') + '/out/vs/workbench/contrib/webview/browser/pre/',",
        "    },",
        "    configurationDefaults: {",
        "      'workbench.colorTheme': 'Default Dark Modern',",
        "      'workbench.startupEditor': 'none',",
        "      'security.workspace.trust.enabled': false,",
        "      'telemetry.telemetryLevel': 'off',",
        "    },",
        "  });",
        "  if (splash) { splash.classList.add('hidden'); setTimeout(() => splash.remove(), 220); }",
        "} catch (err) {",
        "  console.error('[hajimi-web] Failed to start VS Code workbench:', err);",
        "  const el = document.getElementById('hajimi-boot-status');",
        "  if (el) el.textContent = 'Startup error: ' + (err && err.message ? err.message : String(err));",
        "}",
      ].join('\\n');
      document.body.appendChild(script);
    }

    bootWorkbench();
  })();
  </script>
</body>
</html>
`;
}

function ensureCspAllowsLocalGdbAndSvd(html) {
  return html.replace(/<meta\b[^>]*>/gi, (metaTag) => {
    if (!/\bhttp-equiv\s*=\s*(?:"Content-Security-Policy"|'Content-Security-Policy')/i.test(metaTag)) {
      return metaTag;
    }
    return metaTag.replace(
      /(\bcontent\s*=\s*)(?:"([^"]*)"|'([^']*)')/i,
      (_attrMatch, prefix, doubleQuoted, singleQuoted) => {
        const quote = doubleQuoted !== undefined ? '"' : "'";
        const rawPolicy = doubleQuoted !== undefined ? doubleQuoted : singleQuoted;
        const directives = [];
        const byName = new Map();

        for (const chunk of rawPolicy.split(';')) {
          const trimmed = chunk.trim();
          if (!trimmed) continue;
          const tokens = trimmed.split(/\s+/);
          const name = tokens[0].toLowerCase();
          const values = tokens.slice(1);
          if (!byName.has(name)) {
            const entry = { name, values };
            byName.set(name, entry);
            directives.push(entry);
          } else {
            const existing = byName.get(name);
            for (const v of values) {
              if (!existing.values.includes(v)) existing.values.push(v);
            }
          }
        }

        const ensureTokens = (name, requiredTokens) => {
          let entry = byName.get(name);
          if (!entry) {
            entry = { name, values: [] };
            byName.set(name, entry);
            directives.push(entry);
          }
          // Remove 'none' if we are explicitly granting sources for this directive.
          entry.values = entry.values.filter((t) => t.toLowerCase() !== "'none'");
          for (const token of requiredTokens) {
            if (!entry.values.includes(token)) {
              entry.values.push(token);
            }
          }
        };

        const defaultSrc = byName.get('default-src');
        const defaultIsNone = defaultSrc && defaultSrc.values.some((t) => t.toLowerCase() === "'none'");
        if (byName.has('script-src') || defaultIsNone) {
          ensureTokens('script-src', ["'self'", "'wasm-unsafe-eval'", 'blob:']);
        }
        ensureTokens('worker-src', ["'self'", 'blob:']);
        ensureTokens('connect-src', ["'self'", 'blob:', 'data:']);

        const rebuilt =
          directives
            .map((d) => (d.values.length > 0 ? `${d.name} ${d.values.join(' ')}` : d.name))
            .join('; ') + ';';
        return `${prefix}${quote}${rebuilt}${quote}`;
      },
    );
  });
}

function renderIndexHtml(html, extMeta) {
  let rendered = html.replaceAll('{{WORKBENCH_WEB_BASE_URL}}', '.');

  const defaultConfig = {
    additionalBuiltinExtensions: [
      { path: './extensions/serial-plotter-vscode' },
      { path: './extensions/hajimi-vscode' },
    ],
    productConfiguration: {
      nameShort: 'HAJIMI Web IDE',
      nameLong: 'HAJIMI Web IDE',
    },
  };
  if (rendered.includes('{{WORKBENCH_WEB_CONFIGURATION}}')) {
    rendered = rendered.replaceAll(
      '{{WORKBENCH_WEB_CONFIGURATION}}',
      JSON.stringify(defaultConfig).replace(/"/g, '&quot;'),
    );
  }
  if (rendered.includes('{{WORKBENCH_AUTH_SESSION}}')) {
    rendered = rendered.replaceAll('{{WORKBENCH_AUTH_SESSION}}', '');
  }

  const bootstrap = buildRuntimeBootstrapScript(extMeta);
  const swBootstrap = `<script>\n(function () {\n${buildServiceWorkerRegistrationCode()}\n})();\n</script>`;
  const pwaHeadTags = [
    '<meta name="theme-color" content="#1e1e1e" />',
    '<link rel="manifest" href="./manifest.webmanifest" />',
  ].join('\n');

  // Replace any legacy manifest.json link so the PWA shell always points to ./manifest.webmanifest
  if (/<link\b[^>]*rel\s*=\s*["']manifest["'][^>]*>/i.test(rendered)) {
    rendered = rendered.replace(
      /<link\b[^>]*rel\s*=\s*["']manifest["'][^>]*>/i,
      '<link rel="manifest" href="./manifest.webmanifest" />',
    );
  }
  const headInjection = `${rendered.includes('./manifest.webmanifest') ? '<meta name="theme-color" content="#1e1e1e" />' : pwaHeadTags}\n${AI_AGENT_DISCOVERY_HEAD_TAGS}\n${bootstrap}\n${swBootstrap}`;

  if (rendered.includes('</head>')) {
    rendered = rendered.replace('</head>', `${headInjection}\n</head>`);
  } else {
    rendered = `${headInjection}\n${rendered}`;
  }
  if (rendered.includes('</body>')) {
    rendered = rendered.replace('</body>', `${AI_AGENT_DISCOVERY_NOSCRIPT_HTML}\n</body>`);
  }

  return ensureCspAllowsLocalGdbAndSvd(rendered);
}

function findWorkbenchHtml(vscodeWebDir) {
  const candidates = [
    path.join(vscodeWebDir, 'out', 'vs', 'code', 'browser', 'workbench', 'workbench.html'),
    path.join(vscodeWebDir, 'workbench.html'),
    path.join(vscodeWebDir, 'index.html'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(`Could not find workbench.html inside ${vscodeWebDir}`);
}

function copyAssetsTree(assetsDir, outAssetsDir) {
  if (!assetsDir || !fs.existsSync(assetsDir)) return;
  const subdirs = ['toolchain', 'sdk', ...FULL_SDK_ASSET_DIRS];
  for (const sub of subdirs) {
    const src = path.join(assetsDir, sub);
    if (fs.existsSync(src)) {
      copyDirRecursive(src, path.join(outAssetsDir, sub));
    }
  }
}

function writeSdkIndex(outAssetsDir) {
  const sdkDir = path.join(outAssetsDir, 'sdk');
  fs.mkdirSync(sdkDir, { recursive: true });

  const directories = [];
  const variantMap = new Map();
  const variantOrder = { standard: 0, tracing: 1 };

  for (const ent of fs.readdirSync(sdkDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const dirName = ent.name;
    const dirPath = path.join(sdkDir, dirName);
    if (!fs.existsSync(path.join(dirPath, 'manifest.json'))) continue;

    // Let Explorer enumerate the SDK while the source archive is still downloading.
    const archive = path.join(dirPath, 'sdk-sources.json.gz');
    if (fs.existsSync(archive)) {
      const manifestPath = path.join(dirPath, 'manifest.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const sources = JSON.parse(zlib.gunzipSync(fs.readFileSync(archive)).toString('utf8'));
      manifest.overlayPaths = Object.keys(sources.files).filter(name => !name.includes('sdk/python/'));
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    }

    directories.push(dirName);
    const isTracing = dirName.endsWith('-tracing');
    const baseBoard = isTracing ? dirName.slice(0, -'-tracing'.length) : dirName;
    const variant = isTracing ? 'tracing' : 'standard';
    if (!variantMap.has(baseBoard)) {
      variantMap.set(baseBoard, new Set());
    }
    variantMap.get(baseBoard).add(variant);
  }

  directories.sort();
  const boards = Array.from(variantMap.keys()).sort();
  const variants = {};
  for (const board of boards) {
    variants[board] = Array.from(variantMap.get(board)).sort(
      (a, b) => (variantOrder[a] ?? 99) - (variantOrder[b] ?? 99) || a.localeCompare(b),
    );
  }

  const index = {
    schemaVersion: 1,
    boards,
    directories,
    variants,
  };
  fs.writeFileSync(path.join(sdkDir, 'index.json'), JSON.stringify(index, null, 2) + '\n', 'utf8');
  return index;
}

function copyPerfettoUiBundle(perfettoDir, outDir) {
  const skipped = { available: false, path: null, fileCount: 0, totalBytes: 0, maxFileBytes: 0 };
  if (!perfettoDir) return skipped;

  const indexPath = path.join(perfettoDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    console.warn(`[build_gh_pages] WARNING: Skipping Perfetto UI (missing index.html in ${perfettoDir})`);
    return skipped;
  }

  const targetDir = path.join(outDir, 'perfetto');
  copyDirRecursive(perfettoDir, targetDir);

  // Inject same-origin theme bridge so embedded Perfetto UI v60 follows VS Code Dark/Light theme natively.
  const themeBridgeJs = `// SPDX-License-Identifier: Apache-2.0
(function () {
  "use strict";
  var STORAGE_KEY = "perfettoSettings";

  function readStoredSettings() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      var parsed = JSON.parse(raw || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function applyThemeToStorage(theme) {
    if (theme !== "dark" && theme !== "light") return false;
    var current = readStoredSettings();
    var changed = current.theme !== theme;
    current.theme = theme;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    } catch (_) {
      // Ignore storage quota / sandbox restrictions
    }
    var styleId = "hajimi-perfetto-boot-bg";
    var bg = theme === "dark" ? "#1e1e1e" : "#f3f3f3";
    var style = document.getElementById(styleId);
    if (!style) {
      style = document.createElement("style");
      style.id = styleId;
      document.head.appendChild(style);
    }
    style.textContent = "html,body,#app_load{background-color:" + bg + " !important;}";
    return changed;
  }

  try {
    var params = new URLSearchParams(window.location.search);
    var initTheme = params.get("hajimiTheme");
    if (initTheme === "dark" || initTheme === "light") {
      applyThemeToStorage(initTheme);
    }
  } catch (_) {}

  window.addEventListener("message", function (ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== "object" || msg.type !== "hajimi:setTheme") return;
    var targetTheme = msg.theme === "dark" ? "dark" : "light";
    var changed = applyThemeToStorage(targetTheme);
    var alreadyDark = !!document.querySelector(".pf-theme-provider--dark");
    var alreadyLight = !!document.querySelector(".pf-theme-provider--light");
    var domMatches = (targetTheme === "dark" && alreadyDark) || (targetTheme === "light" && alreadyLight);
    if (changed || ((alreadyDark || alreadyLight) && !domMatches)) {
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: "hajimi:themeReloading", theme: targetTheme }, "*");
        }
      } catch (_) {}
      try {
        var nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set("hajimiTheme", targetTheme);
        window.location.replace(nextUrl.toString());
      } catch (_) {
        window.location.reload();
      }
    }
  });
})();
`;
  fs.writeFileSync(path.join(targetDir, 'hajimi-theme-bridge.js'), themeBridgeJs, 'utf8');
  const outIndexPath = path.join(targetDir, 'index.html');
  const rawHtml = fs.readFileSync(outIndexPath, 'utf8');
  if (!rawHtml.includes('hajimi-theme-bridge.js')) {
    const patchedHtml = rawHtml.replace(
      /<head([^>]*)>/i,
      '<head$1>\n  <script src="hajimi-theme-bridge.js"></script>'
    );
    fs.writeFileSync(outIndexPath, patchedHtml, 'utf8');
  }

  let fileCount = 0;
  let totalBytes = 0;
  let maxFileBytes = 0;

  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
        const stat = fs.statSync(full);
        const rel = path.relative(outDir, full).split(path.sep).join('/');
        if (stat.size >= MAX_STATIC_FILE_BYTES) {
          throw new Error(
            `Perfetto UI file exceeds 25 MB limit: ${rel} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`,
          );
        }
        fileCount++;
        totalBytes += stat.size;
        if (stat.size > maxFileBytes) maxFileBytes = stat.size;
      }
    }
  }
  walk(targetDir);

  return {
    available: true,
    path: 'perfetto/index.html',
    fileCount,
    totalBytes,
    maxFileBytes,
  };
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function copyGdbToolchainAssets(toolchainDir, outDir, outAssetsDir) {
  const result = {
    available: false,
    gdbWasm: null,
    gdbJs: null,
    gdbLicenses: null,
    gdbManifest: null,
  };
  if (!toolchainDir || !fs.existsSync(toolchainDir)) return result;

  const srcGdbWasm = path.join(toolchainDir, 'gdb.wasm.gz');
  const srcGdbJs = path.join(toolchainDir, 'gdb.js');
  if (!fs.existsSync(srcGdbWasm) || !fs.existsSync(srcGdbJs)) {
    // Ensure partial GDB files are never left exposed in assets/toolchain/.
    for (const stale of ['gdb.wasm.gz', 'gdb.js', 'gdb-licenses.tar.gz', 'gdb-manifest.json']) {
      fs.rmSync(path.join(outAssetsDir, 'toolchain', stale), { force: true });
    }
    return result;
  }

  const rootToolchainDir = path.join(outDir, 'toolchain');
  const assetsToolchainDir = path.join(outAssetsDir, 'toolchain');
  fs.mkdirSync(rootToolchainDir, { recursive: true });
  fs.mkdirSync(assetsToolchainDir, { recursive: true });

  const mirrorFile = (name) => {
    const src = path.join(toolchainDir, name);
    if (!fs.existsSync(src)) return false;
    fs.copyFileSync(src, path.join(rootToolchainDir, name));
    fs.copyFileSync(src, path.join(assetsToolchainDir, name));
    return true;
  };

  mirrorFile('gdb.wasm.gz');
  mirrorFile('gdb.js');
  result.available = true;
  result.gdbWasm = 'toolchain/gdb.wasm.gz';
  result.gdbJs = 'toolchain/gdb.js';
  if (mirrorFile('gdb-licenses.tar.gz')) {
    result.gdbLicenses = 'toolchain/gdb-licenses.tar.gz';
  }
  if (mirrorFile('gdb-manifest.json')) {
    result.gdbManifest = 'toolchain/gdb-manifest.json';
  }
  return result;
}

function packageCompressedSvds(repoRoot, outDir, outAssetsDir) {
  const rootSvdDir = path.join(outDir, 'svd');
  const assetsSvdDir = path.join(outAssetsDir, 'svd');
  const svdPaths = {};
  const svdMeta = {};

  for (const entry of BOARD_SVD_SOURCES) {
    const srcPath = path.join(repoRoot, entry.sourceRelPath);
    if (!fs.existsSync(srcPath)) {
      console.warn(`[build_gh_pages] WARNING: Missing SVD source for ${entry.board}: ${srcPath}`);
      continue;
    }
    const raw = fs.readFileSync(srcPath);
    const gz = zlib.gzipSync(raw, { level: 9, mtime: 0 });
    if (gz.length >= MAX_STATIC_FILE_BYTES) {
      throw new Error(
        `Compressed SVD for ${entry.board} exceeds 25 MB limit (${(gz.length / 1024 / 1024).toFixed(2)} MB)`,
      );
    }

    fs.mkdirSync(rootSvdDir, { recursive: true });
    fs.mkdirSync(assetsSvdDir, { recursive: true });
    const filename = `${entry.board}.svd.gz`;
    fs.writeFileSync(path.join(rootSvdDir, filename), gz);
    fs.writeFileSync(path.join(assetsSvdDir, filename), gz);

    const relPath = `svd/${filename}`;
    svdPaths[entry.board] = relPath;
    svdMeta[entry.board] = {
      path: relPath,
      source: entry.sourceRelPath,
      rawSize: raw.length,
      size: gz.length,
      sha256: sha256Buffer(gz),
    };
  }

  return { svdPaths, svdMeta };
}

function copyAuxiliaryToolchainAssets(toolchainDir, outAssetsDir) {
  if (!toolchainDir || !fs.existsSync(toolchainDir)) return;
  const assetsToolchainDir = path.join(outAssetsDir, 'toolchain');
  for (const name of AUXILIARY_TOOLCHAIN_FILES) {
    const src = path.join(toolchainDir, name);
    const dst = path.join(assetsToolchainDir, name);
    if (fs.existsSync(src) && path.resolve(src) !== path.resolve(dst)) {
      fs.mkdirSync(assetsToolchainDir, { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
}

function writeAssetsManifest(outDir, outAssetsDir, meta) {
  const toolchainDir = path.join(outAssetsDir, 'toolchain');
  const hasLlvmWasm = fs.existsSync(path.join(toolchainDir, 'llvm-arm.wasm.gz'));
  const hasClangRes = fs.existsSync(path.join(toolchainDir, 'clang-res-bundle.json.gz'));
  const hasWebTreeSitterJs = fs.existsSync(path.join(toolchainDir, 'web-tree-sitter.js'));
  const hasTreeSitterWasmGz = fs.existsSync(path.join(toolchainDir, 'tree-sitter.wasm.gz'));
  const hasTreeSitterCWasmGz = fs.existsSync(path.join(toolchainDir, 'tree-sitter-c.wasm.gz'));
  const hasClangFormatWasmGz = fs.existsSync(path.join(toolchainDir, 'clang-format.wasm.gz'));
  const hasStm32PackagesGz = fs.existsSync(path.join(toolchainDir, 'stm32-packages.json.gz'));

  const buildLspSection = (prefix) => {
    const lsp = {};
    if (hasWebTreeSitterJs) lsp.webTreeSitterJs = `${prefix}toolchain/web-tree-sitter.js`;
    if (hasTreeSitterWasmGz) lsp.treeSitterWasmGz = `${prefix}toolchain/tree-sitter.wasm.gz`;
    if (hasTreeSitterCWasmGz) lsp.treeSitterCWasmGz = `${prefix}toolchain/tree-sitter-c.wasm.gz`;
    return Object.keys(lsp).length > 0 ? lsp : null;
  };
  const buildFormatterSection = (prefix) => {
    if (!hasClangFormatWasmGz) return null;
    return {
      clangFormatWasmGz: `${prefix}toolchain/clang-format.wasm.gz`,
    };
  };
  const buildPinoutSection = (prefix) => {
    if (!hasStm32PackagesGz) return null;
    return {
      stm32PackagesGz: `${prefix}toolchain/stm32-packages.json.gz`,
    };
  };

  const rootLsp = buildLspSection('assets/');
  const rootFormatter = buildFormatterSection('assets/');
  const rootPinout = buildPinoutSection('assets/');
  const assetsLsp = buildLspSection('');
  const assetsFormatter = buildFormatterSection('');
  const assetsPinout = buildPinoutSection('');

  let hajimiVersion = '1.0.0';
  try {
    const rootPkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
    if (typeof rootPkg?.version === 'string' && rootPkg.version.trim()) {
      hajimiVersion = rootPkg.version.trim();
    }
  } catch {
    // ignore
  }

  const rootManifest = {
    schemaVersion: 1,
    version: hajimiVersion,
    commit: meta.seedMeta.commit,
    workspaceSeed: 'assets/workspace-seed.json.gz',
    gdbWasm: meta.gdbMeta.gdbWasm,
    gdbJs: meta.gdbMeta.gdbJs,
    gdbLicenses: meta.gdbMeta.gdbLicenses,
    gdbManifest: meta.gdbMeta.gdbManifest,
    toolchain: {
      llvmWasm: hasLlvmWasm ? 'assets/toolchain/llvm-arm.wasm.gz' : null,
      clangResBundle: hasClangRes ? 'assets/toolchain/clang-res-bundle.json.gz' : null,
      gdbWasm: meta.gdbMeta.gdbWasm,
      gdbJs: meta.gdbMeta.gdbJs,
      gdbLicenses: meta.gdbMeta.gdbLicenses,
      gdbManifest: meta.gdbMeta.gdbManifest,
    },
    ...(rootLsp ? { lsp: rootLsp } : {}),
    ...(rootFormatter ? { formatter: rootFormatter } : {}),
    ...(rootPinout ? { pinout: rootPinout } : {}),
    svd: meta.svdResult.svdPaths,
    svdMeta: meta.svdResult.svdMeta,
    sdkIndex: 'assets/sdk/index.json',
    perfettoUi: meta.perfettoMeta?.available ? meta.perfettoMeta.path : null,
  };

  const fileHashes = {};
  const assetHashEntries = [];
  (function walkAssetHashes(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walkAssetHashes(full);
      } else if (ent.isFile() && ent.name !== 'assets-manifest.json') {
        const rel = path.relative(outAssetsDir, full).split(path.sep).join('/');
        if (
          ent.name.endsWith('.gz') ||
          ent.name === 'gdb.js' ||
          ent.name === 'web-tree-sitter.js' ||
          ent.name.endsWith('.svd') ||
          ent.name === 'manifest.json' ||
          FULL_SDK_ASSET_DIRS.some((d) => rel.startsWith(`${d}/`))
        ) {
          const buf = fs.readFileSync(full);
          assetHashEntries.push([
            rel,
            {
              size: buf.length,
              sha256: crypto.createHash('sha256').update(buf).digest('hex'),
            },
          ]);
        }
      }
    }
  })(outAssetsDir);
  assetHashEntries.sort((a, b) => a[0].localeCompare(b[0]));
  for (const [rel, metaObj] of assetHashEntries) {
    fileHashes[rel] = metaObj;
  }

  // 收集同源静态工作台、扩展与 Perfetto UI 文件清单供离线 PWA 预缓存使用（不遗漏 /out、/extensions、/perfetto）
  const precacheShellFiles = [];
  for (const shellDir of ['out', 'extensions', 'perfetto']) {
    const absDir = path.join(outDir, shellDir);
    if (!fs.existsSync(absDir)) continue;
    (function walkShell(dir) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walkShell(full);
        } else if (ent.isFile()) {
          if (ent.name.endsWith('.map')) continue;
          const rel = path.relative(outDir, full).split(path.sep).join('/');
          precacheShellFiles.push(rel);
        }
      }
    })(absDir);
  }
  precacheShellFiles.sort();

  // Integrity metadata for every shell target (workbench / extensions / Perfetto).
  // SW precache uses this to reject a truncated or stale cached response on resume.
  const precacheFileMeta = {};
  for (const rel of precacheShellFiles) {
    const bytes = fs.readFileSync(path.join(outDir, rel));
    precacheFileMeta[rel] = {
      size: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    };
  }

  // 精确计算离线预缓存期望条目数（与 sw-offline.js 的 collectPrecacheUrls 去重集合一致）
  const expectedPrecacheSet = new Set([
    './',
    './index.html',
    './manifest.webmanifest',
    './assets/icon.svg',
    './assets/icon-192.png',
    './assets/icon-512.png',
    './hajimi-hw-bridge.js',
    './webmcp-host-shim.js',
    './assets-manifest.json',
    './assets/assets-manifest.json',
    './assets/sdk/index.json',
    './assets/workspace-seed.json.gz',
  ]);
  for (const rel of precacheShellFiles) expectedPrecacheSet.add(`./${rel}`);
  const fullSdkAssetFiles = [];
  const basePrecacheSet = new Set(expectedPrecacheSet);
  for (const rel of Object.keys(fileHashes)) {
    expectedPrecacheSet.add(`./assets/${rel}`);
    if (FULL_SDK_ASSET_DIRS.some((d) => rel.startsWith(`${d}/`))) {
      fullSdkAssetFiles.push(rel);
    } else {
      basePrecacheSet.add(`./assets/${rel}`);
    }
  }
  // Keep the manifest's explicit target list authoritative for both the SW
  // and the sidebar status. The GDB manifest is not part of fileHashes, so
  // compute the same canonical fallback targets here instead of undercounting.
  const addExpectedAsset = (raw, optional = false) => {
    if (typeof raw !== 'string' || !raw) return;
    const norm = raw.replace(/^\/+/, '').replace(/^assets\//, '');
    if (!norm) return;
    const target = `./assets/${norm}`;
    expectedPrecacheSet.add(target);
    if (!optional) basePrecacheSet.add(target);
  };
  for (const raw of [meta.gdbMeta?.gdbWasm, meta.gdbMeta?.gdbJs, meta.gdbMeta?.gdbManifest]) {
    addExpectedAsset(raw);
  }
  for (const raw of Object.values(meta.svdResult?.svdPaths || {})) addExpectedAsset(raw);
  fullSdkAssetFiles.sort();
  const precacheTargets = Array.from(expectedPrecacheSet).sort();
  const basePrecacheTargetCount = basePrecacheSet.size;
  const precacheTargetCount = expectedPrecacheSet.size;
  const hasPyodide = fs.existsSync(path.join(outAssetsDir, 'pyodide', 'pyodide.js'));
  const hasZephyrOffline = fs.existsSync(path.join(outAssetsDir, 'zephyr-offline', 'index.json'));

  rootManifest.precacheShellFiles = precacheShellFiles;
  rootManifest.precacheFileMeta = precacheFileMeta;
  rootManifest.fullSdkAssetFiles = fullSdkAssetFiles;
  rootManifest.basePrecacheTargetCount = basePrecacheTargetCount;
  rootManifest.precacheTargetCount = precacheTargetCount;
  rootManifest.precacheTargets = precacheTargets;
  rootManifest.pyodideBase = hasPyodide ? 'assets/pyodide/' : null;
  rootManifest.zephyrOfflineIndex = hasZephyrOffline ? 'assets/zephyr-offline/index.json' : null;

  const assetsManifest = {
    schemaVersion: 1,
    version: hajimiVersion,
    commit: meta.seedMeta.commit,
    workspaceSeed: 'workspace-seed.json.gz',
    gdbWasm: meta.gdbMeta.gdbWasm,
    gdbJs: meta.gdbMeta.gdbJs,
    gdbLicenses: meta.gdbMeta.gdbLicenses,
    gdbManifest: meta.gdbMeta.gdbManifest,
    toolchain: {
      llvmWasm: hasLlvmWasm ? 'toolchain/llvm-arm.wasm.gz' : null,
      clangResBundle: hasClangRes ? 'toolchain/clang-res-bundle.json.gz' : null,
      gdbWasm: meta.gdbMeta.gdbWasm,
      gdbJs: meta.gdbMeta.gdbJs,
      gdbLicenses: meta.gdbMeta.gdbLicenses,
      gdbManifest: meta.gdbMeta.gdbManifest,
    },
    ...(assetsLsp ? { lsp: assetsLsp } : {}),
    ...(assetsFormatter ? { formatter: assetsFormatter } : {}),
    ...(assetsPinout ? { pinout: assetsPinout } : {}),
    ...(hasPyodide ? { pyodideBase: 'pyodide/' } : {}),
    ...(hasZephyrOffline ? { zephyrOfflineIndex: 'zephyr-offline/index.json' } : {}),
    svd: meta.svdResult.svdPaths,
    svdMeta: meta.svdResult.svdMeta,
    sdkIndex: 'sdk/index.json',
    perfettoUi: meta.perfettoMeta?.available ? `../${meta.perfettoMeta.path}` : null,
    precacheShellFiles,
    precacheFileMeta,
    fullSdkAssetFiles,
    basePrecacheTargetCount,
    precacheTargetCount,
    precacheTargets,
    fileHashes,
  };

  const assetsManifestText = JSON.stringify(assetsManifest, null, 2) + '\n';
  const manifestHash = crypto.createHash('sha256').update(assetsManifestText, 'utf8').digest('hex').slice(0, 12);

  fs.writeFileSync(path.join(outDir, 'assets-manifest.json'), JSON.stringify(rootManifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outAssetsDir, 'assets-manifest.json'), assetsManifestText, 'utf8');
  return { rootManifest, assetsManifest, manifestHash, precacheTargetCount };
}

function verifyStaticLimits(outDir) {
  const MAX_PAGES_FILE_BYTES = 100 * 1024 * 1024;
  const oversized = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        const stat = fs.statSync(full);
        const rel = path.relative(outDir, full).split(path.sep).join('/');
        const limit =
          rel.startsWith('assets/') ||
          rel.startsWith('toolchain/') ||
          rel.startsWith('svd/') ||
          rel.startsWith('perfetto/')
            ? MAX_STATIC_FILE_BYTES
            : MAX_PAGES_FILE_BYTES;
        if (stat.size >= limit) {
          oversized.push({ file: rel, size: stat.size, limit });
        }
      }
    }
  }
  walk(outDir);
  if (oversized.length > 0) {
    const detail = oversized
      .map((o) => `${o.file} (${(o.size / 1024 / 1024).toFixed(2)} MB >= ${(o.limit / 1024 / 1024).toFixed(0)} MB)`)
      .join(', ');
    throw new Error(`Static bundle contains oversized files: ${detail}`);
  }
}

function main() {
  const args = parseArgs(process.argv);
  if (!args['hajimi-ext-dir'] && args['mambo-ext-dir']) {
    args['hajimi-ext-dir'] = args['mambo-ext-dir'];
  }
  const required = ['vscode-web-dir', 'hajimi-ext-dir', 'plotter-ext-dir', 'assets-dir', 'repo-root', 'out-dir'];
  for (const key of required) {
    if (!args[key]) {
      throw new Error(`Missing required argument --${key}`);
    }
  }

  const vscodeWebDir = path.resolve(args['vscode-web-dir']);
  const mamboExtDir = path.resolve(args['hajimi-ext-dir']);
  const plotterExtDir = path.resolve(args['plotter-ext-dir']);
  const assetsDir = path.resolve(args['assets-dir']);
  const perfettoDir = args['perfetto-dir'] ? path.resolve(args['perfetto-dir']) : null;
  const toolchainDir = args['toolchain-dir']
    ? path.resolve(args['toolchain-dir'])
    : path.join(assetsDir, 'toolchain');
  const repoRoot = path.resolve(args['repo-root']);
  const outDir = path.resolve(args['out-dir']);
  const siteCommit = typeof args['site-commit'] === 'string' && args['site-commit'].trim()
    ? args['site-commit'].trim()
    : undefined;

  const mamboId = readExtensionId(mamboExtDir, 'captainkaz.hajimi-vscode');
  const plotterId = readExtensionId(plotterExtDir, 'captainkaz.serial-plotter-vscode');

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 1. Copy official vscode-web standalone
  copyDirRecursive(vscodeWebDir, outDir);

  // 2. Embed both independent VS Code Web extensions (ensure package.nls.json exists to avoid 404s)
  const mamboOut = path.join(outDir, 'extensions', 'hajimi-vscode');
  const plotterOut = path.join(outDir, 'extensions', 'serial-plotter-vscode');
  copyDirRecursive(mamboExtDir, mamboOut, EXT_SKIP_DIRS);
  copyDirRecursive(plotterExtDir, plotterOut, EXT_SKIP_DIRS);
  for (const extOut of [mamboOut, plotterOut]) {
    const nlsPath = path.join(extOut, 'package.nls.json');
    if (!fs.existsSync(nlsPath)) fs.writeFileSync(nlsPath, '{}\n', 'utf8');
  }
  // Cache-bust fixed webview asset filenames (webview.js / webview.css) per deploy commit
  const plotterWebviewHtml = path.join(plotterOut, 'media', 'plotter', 'webview.html');
  if (fs.existsSync(plotterWebviewHtml)) {
    const ver = detectRepoCommit(repoRoot).slice(0, 10) + '-' + Date.now().toString(36);
    const html = fs.readFileSync(plotterWebviewHtml, 'utf8');
    const busted = html.replace(/(webview\.(?:js|css))(?=["'])/g, `$1?v=${ver}`);
    fs.writeFileSync(plotterWebviewHtml, busted, 'utf8');
  }

  // The nested VS Code worker controls the iframe, so the root PWA worker
  // cannot serve Plotter assets to it. Pin cache reads to this build's bytes.
  const frameWorker = path.join(outDir, 'out/vs/workbench/contrib/webview/browser/pre/service-worker.js');
  const plotAssets = path.join(plotterOut, 'media/plotter/assets');
  if (fs.existsSync(frameWorker) && fs.existsSync(plotAssets)) {
    const hashes = {};
    for (const name of fs.readdirSync(plotAssets)) {
      if (!/\.(js|css|wasm)$/.test(name)) continue;
      hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(plotAssets, name))).digest('hex');
    }
    const bridge = fs.readFileSync(new URL('./pwa/plotter-cache.js', import.meta.url), 'utf8');
    fs.appendFileSync(frameWorker, '\n;' + bridge.replace('__PLOTTER_HASHES__', JSON.stringify(hashes)));
  }

  // 3. Emit WebMCP host shim and top-level Window <-> Worker hardware/FS bridge
  fs.writeFileSync(path.join(outDir, 'webmcp-host-shim.js'), WEBMCP_HOST_SHIM_JS, 'utf8');
  fs.writeFileSync(path.join(outDir, 'hajimi-hw-bridge.js'), HAJIMI_HW_BRIDGE_JS, 'utf8');

  // 4. Render workbench.html -> index.html (prefer direct ES module bootstrap for standalone vscode-web)
  let vscodeVersion = '1.151.1';
  try {
    const vscPkg = JSON.parse(fs.readFileSync(path.join(vscodeWebDir, 'package.json'), 'utf8'));
    if (typeof vscPkg.version === 'string' && vscPkg.version.length > 0) vscodeVersion = vscPkg.version;
  } catch {
    // Keep fallback version
  }
  const buildCommit = siteCommit || detectRepoCommit(repoRoot);
  const internalMain = path.join(outDir, 'out', 'vs', 'workbench', 'workbench.web.main.internal.js');
  const indexHtml = fs.existsSync(internalMain)
    ? renderStandaloneIndexHtml({ mamboId, plotterId, vscodeVersion, buildCommit })
    : renderIndexHtml(fs.readFileSync(findWorkbenchHtml(vscodeWebDir), 'utf8'), {
        mamboId,
        plotterId,
        buildCommit,
      });
  fs.writeFileSync(path.join(outDir, 'index.html'), indexHtml, 'utf8');

  // 5. Patch webview pre/index.html to permit strict same-origin hosting (GitHub Pages / localhost),
  //    grant WebUSB/WebSerial/WebHID permissions to embedded webview iframes,
  //    ensure CSP permits same-origin toolchain/gdb.js, toolchain/gdb.wasm.gz, svd/*.svd.gz, and WebAssembly,
  //    AND recompute the CSP <meta> script-src 'sha256-...' hash dynamically so any vscode-web version works.
  const webviewPrePath = path.join(outDir, 'out', 'vs', 'workbench', 'contrib', 'webview', 'browser', 'pre', 'index.html');
  if (fs.existsSync(webviewPrePath)) {
    const preHtml = fs.readFileSync(webviewPrePath, 'utf8');
    let patched = preHtml;
    const targetCheck = 'if (hostname === parentOriginHash || hostname.startsWith(parentOriginHash + \'.\')) {';
    if (patched.includes(targetCheck)) {
      patched = patched.replace(
        targetCheck,
        'if (hostname === parentOriginHash || hostname.startsWith(parentOriginHash + \'.\') || window.location.origin === parentOrigin) {',
      );
    }
    const targetAllow = "const allowRules = ['cross-origin-isolated;', 'autoplay;'];";
    if (patched.includes(targetAllow)) {
      patched = patched.replace(
        targetAllow,
        "const allowRules = ['usb;', 'serial;', 'hid;', 'cross-origin-isolated;', 'autoplay;'];",
      );
    }
    if (patched !== preHtml) {
      const inlineMatch = patched.match(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/i);
      if (inlineMatch) {
        const newHash = crypto.createHash('sha256').update(inlineMatch[1], 'utf8').digest('base64');
        patched = patched.replace(
          /(script-src\s+)'sha256-[^']+'/i,
          `$1'sha256-${newHash}'`,
        );
      }
    }
    patched = ensureCspAllowsLocalGdbAndSvd(patched);
    if (patched !== preHtml) {
      fs.writeFileSync(webviewPrePath, patched, 'utf8');
    }
  }

  // 5a. Ensure webWorkerExtensionHostIframe.html CSP (if present) allows same-origin Wasm/Worker/SVD loading
  const workerHostIframePath = path.join(
    outDir,
    'out',
    'vs',
    'workbench',
    'services',
    'extensions',
    'worker',
    'webWorkerExtensionHostIframe.html',
  );
  if (fs.existsSync(workerHostIframePath)) {
    const workerHtml = fs.readFileSync(workerHostIframePath, 'utf8');
    const patchedWorkerHtml = ensureCspAllowsLocalGdbAndSvd(workerHtml);
    if (patchedWorkerHtml !== workerHtml) {
      fs.writeFileSync(workerHostIframePath, patchedWorkerHtml, 'utf8');
    }
  }

  // 5b. Also allow usb/serial/hid on the outer iframe.webview container created by vscode-web workbench
  const workbenchInternalPath = path.join(outDir, 'out', 'vs', 'workbench', 'workbench.web.main.internal.js');
  if (fs.existsSync(workbenchInternalPath)) {
    const wbJs = fs.readFileSync(workbenchInternalPath, 'utf8');
    const targetWbAllow = '["cross-origin-isolated","autoplay"]';
    if (wbJs.includes(targetWbAllow)) {
      fs.writeFileSync(
        workbenchInternalPath,
        wbJs.replaceAll(targetWbAllow, '["usb","serial","hid","cross-origin-isolated","autoplay"]'),
        'utf8',
      );
    }
  }

  // 6. Generate workspace seed archive, copy toolchain/sdk/pyodide assets,
  //    write assets/sdk/index.json, mirror optional GDB & LSP/formatter Wasm & Perfetto UI assets,
  //    package per-board gzipped SVDs, emit PWA offline shell & assets-manifest.json
  const outAssetsDir = path.join(outDir, 'assets');
  fs.mkdirSync(outAssetsDir, { recursive: true });
  const seedMeta = buildWorkspaceSeed(repoRoot, path.join(outAssetsDir, 'workspace-seed.json.gz'), siteCommit);
  // All channels use the same build runtime, including standalone local previews.
  const sdk = path.join(assetsDir, 'west-wasm');
  if (!fs.existsSync(sdk)) {
    const prepare = fileURLToPath(new URL('../sdk/wasm/build.sh', import.meta.url));
    execFileSync('bash', [prepare, assetsDir], { stdio: 'inherit' });
  }
  for (const file of ['bootstrap.js', 'ide-worker.js', 'cm.wasm', 'ninja.wasm',
    'llvm.wasm.gz', 'module-paths.json', 'boards.json', 'zeph.json.gz', 'family.json.gz', 'h7.json.gz']) {
    if (!fs.statSync(path.join(sdk, file)).size) throw Error('Empty West SDK asset: ' + file);
  }
  copyAssetsTree(assetsDir, outAssetsDir);
  copyAuxiliaryToolchainAssets(toolchainDir, outAssetsDir);
  const sdkIndex = writeSdkIndex(outAssetsDir);
  const gdbMeta = copyGdbToolchainAssets(toolchainDir, outDir, outAssetsDir);
  const perfettoMeta = copyPerfettoUiBundle(perfettoDir, outDir);
  const svdResult = packageCompressedSvds(repoRoot, outDir, outAssetsDir);
  const manifestResult = writeAssetsManifest(outDir, outAssetsDir, { seedMeta, gdbMeta, svdResult, perfettoMeta });

  // 6b. Emit offline-capable PWA shell (manifest.webmanifest + HAJIMI SVG/PNG icons + sw-offline.js)
  //     and publish plain-text AI Agent direct connection guide at same-origin /ai-connect.txt & /llms.txt
  const hajimiRepoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const aiConnectSrc = path.join(hajimiRepoRoot, 'docs', 'web-ide-ai-connect.txt');
  if (fs.existsSync(aiConnectSrc)) {
    fs.copyFileSync(aiConnectSrc, path.join(outDir, 'ai-connect.txt'));
    fs.copyFileSync(aiConnectSrc, path.join(outDir, 'llms.txt'));
  }
  const ideAssetsDir = path.join(hajimiRepoRoot, 'assets');
  const iconOutPath = path.join(outAssetsDir, 'icon.svg');
  const srcIconPath = path.join(assetsDir, 'icon.svg');
  const ideIconPath = path.join(ideAssetsDir, 'icon.svg');
  if (!fs.existsSync(iconOutPath)) {
    if (fs.existsSync(srcIconPath)) {
      fs.copyFileSync(srcIconPath, iconOutPath);
    } else if (fs.existsSync(ideIconPath)) {
      fs.copyFileSync(ideIconPath, iconOutPath);
    } else {
      fs.writeFileSync(iconOutPath, DEFAULT_PWA_ICON_SVG, 'utf8');
    }
  }
  for (const pngIcon of ['icon-192.png', 'icon-512.png']) {
    const outPng = path.join(outAssetsDir, pngIcon);
    const srcPng = path.join(assetsDir, pngIcon);
    const idePng = path.join(ideAssetsDir, pngIcon);
    if (!fs.existsSync(outPng)) {
      if (fs.existsSync(srcPng)) {
        fs.copyFileSync(srcPng, outPng);
      } else if (fs.existsSync(idePng)) {
        fs.copyFileSync(idePng, outPng);
      }
    }
  }
  const pwaManifest = buildPwaManifest(outDir);
  fs.writeFileSync(path.join(outDir, 'manifest.webmanifest'), JSON.stringify(pwaManifest, null, 2) + '\n', 'utf8');
  // 确定性版本号：仅依赖构建 commit 与 assets-manifest 内容哈希（去除时间戳，同 commit 重建不清空离线缓存）
  const pwaBuildVersion = `${seedMeta.commit.slice(0, 12)}-${manifestResult.manifestHash}`;
  const pwaCacheName = `hajimi-ide-offline-${pwaBuildVersion}`;
  manifestResult.rootManifest.pwaCacheName = pwaCacheName;
  manifestResult.assetsManifest.pwaCacheName = pwaCacheName;
  fs.writeFileSync(path.join(outDir, 'assets-manifest.json'), JSON.stringify(manifestResult.rootManifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outAssetsDir, 'assets-manifest.json'), JSON.stringify(manifestResult.assetsManifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'sw-offline.js'), renderOfflineServiceWorkerJs(pwaBuildVersion), 'utf8');

  // 7. Enforce <25 MB single-file limit across static assets and <100 MB across entire bundle
  verifyStaticLimits(outDir);

  const svdSummary = Object.entries(svdResult.svdMeta)
    .map(([board, info]) => `${board}=${(info.size / 1024).toFixed(1)}KB`)
    .join(', ');
  const perfettoSummary = perfettoMeta.available
    ? `${perfettoMeta.fileCount} files (${(perfettoMeta.totalBytes / 1024 / 1024).toFixed(2)} MB)`
    : 'skipped';
  const sdkSummary =
    sdkIndex.directories.length > 0 ? sdkIndex.directories.join(', ') : 'none';
  console.log(
    `[build_gh_pages] Assembled ${outDir}: extensions=[${plotterId}, ${mamboId}], seed=${seedMeta.fileCount} files (${(seedMeta.size / 1024).toFixed(1)} KB, commit=${seedMeta.commit.slice(0, 12)}), gdb=${gdbMeta.available ? 'bundled' : 'skipped'}, perfetto=${perfettoSummary}, sdk=[${sdkSummary}], svd=[${svdSummary}], pwa=${pwaBuildVersion}`,
  );
}

export {
  DEFAULT_PWA_ICON_SVG,
  HAJIMI_HW_BRIDGE_JS,
  buildPwaManifest,
  buildServiceWorkerRegistrationCode,
  renderIndexHtml,
  renderOfflineServiceWorkerJs,
  renderStandaloneIndexHtml,
  writeAssetsManifest,
};

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  main();
}
