// SPDX-License-Identifier: Apache-2.0
// Client-side Service Worker lifecycle state machine for HAJIMI Web IDE.
// Keep browser API calls here (not in a Node-only module); the Pages builder
// embeds this file inside <script>.
(function () {
  if (!("serviceWorker" in navigator) || typeof navigator.serviceWorker.getRegistrations !== "function") {
    return;
  }

  const APPLY_TIMEOUT_MS = 8000;
  const INSTALL_WAIT_MS = 10000;
  let currentReg = null;
  let pendingWorker = null;
  let dismissedWorker = null;
  let banner = null;
  let bannerText = null;
  let bannerStatus = null;
  let bannerButton = null;
  let reloadScheduled = false;
  let applying = false;
  let applyWait = null;
  let applyTimer = null;
  let sawControllerChange = false;
  let knownRemoteCommit = "";
  const controllerAtStart = navigator.serviceWorker.controller;
  const hadController = Boolean(controllerAtStart);

  function setBanner(state, mode, text, buttonText, disabled) {
    if (!banner) return;
    banner.dataset.hajimiUpdateState = state;
    if (mode) banner.dataset.mode = mode;
    if (bannerText) bannerText.textContent = text;
    if (bannerButton) {
      bannerButton.disabled = Boolean(disabled);
      bannerButton.textContent = buttonText;
    }
  }

  function reloadOnce(label) {
    if (reloadScheduled) return;
    reloadScheduled = true;
    setBanner("reloading", "reload", bannerText ? bannerText.textContent : "新版本已就绪", label || "正在刷新...", true);
    window.setTimeout(() => window.location.reload(), 0);
  }

  function ensureBanner(remoteCommit) {
    if (banner && banner.isConnected) return;
    banner = document.createElement("div");
    banner.id = "hajimi-update-banner";
    banner.dataset.hajimiUpdateState = "ready";
    banner.dataset.mode = "apply";
    banner.style.cssText =
      "position:fixed;bottom:14px;right:14px;z-index:2147483647;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:6px;background:#1f2937;border:1px solid #38bdf8;box-shadow:0 8px 24px rgba(0,0,0,0.45);color:#f8fafc;font:13px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;max-width:min(680px,calc(100vw - 28px));";
    const copy = document.createElement("div");
    copy.style.cssText = "display:flex;flex-direction:column;gap:2px;min-width:0;";
    bannerText = document.createElement("span");
    const commit = remoteCommit || knownRemoteCommit;
    bannerText.textContent = commit
      ? "发现 HAJIMI Web IDE 新版本 (" + String(commit).slice(0, 7) + ")，已下载完成"
      : "发现 HAJIMI Web IDE 新版本，已下载完成";
    bannerStatus = document.createElement("span");
    bannerStatus.className = "hajimi-update-status";
    bannerStatus.style.cssText = "font-size:11.5px;color:#cbd5e1;white-space:normal;";
    bannerStatus.textContent = "点击更新会切换到新版并刷新当前页面";
    copy.appendChild(bannerText);
    copy.appendChild(bannerStatus);

    bannerButton = document.createElement("button");
    bannerButton.type = "button";
    bannerButton.textContent = "立即更新";
    bannerButton.style.cssText = "padding:4px 10px;border:0;border-radius:4px;background:#0284c7;color:#fff;cursor:pointer;font-weight:600;flex:none;";
    bannerButton.addEventListener("click", onBannerAction);
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.textContent = "稍后";
    closeButton.style.cssText = "padding:4px 8px;border:1px solid #475569;border-radius:4px;background:transparent;color:#cbd5e1;cursor:pointer;flex:none;";
    closeButton.addEventListener("click", () => {
      if (applying) return;
      dismissedWorker = pendingWorker || currentReg && currentReg.waiting || null;
      banner.remove();
      banner = null;
      bannerText = null;
      bannerStatus = null;
      bannerButton = null;
    });
    banner.appendChild(copy);
    banner.appendChild(bannerButton);
    banner.appendChild(closeButton);
    document.body.appendChild(banner);
  }

  function showUpdateBanner(reg, remoteCommit, targetWorker) {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", () => showUpdateBanner(reg, remoteCommit, targetWorker), { once: true });
      return;
    }
    if (reg) currentReg = reg;
    const waiting = targetWorker || (currentReg && currentReg.waiting) || pendingWorker || null;
    if (dismissedWorker && waiting && dismissedWorker === waiting) return;
    if (dismissedWorker === "reload" && !waiting) return;
    pendingWorker = waiting;
    if (reloadScheduled || applying) return;
    ensureBanner(remoteCommit);
    setBanner(
      "ready",
      "apply",
      remoteCommit || knownRemoteCommit
        ? "发现 HAJIMI Web IDE 新版本 (" + String(remoteCommit || knownRemoteCommit).slice(0, 7) + ")，已下载完成"
        : "发现 HAJIMI Web IDE 新版本，已下载完成",
      "立即更新",
      false
    );
    if (bannerStatus) bannerStatus.textContent = "点击更新会切换到新版并刷新当前页面";
  }

  function showActivatedBanner(reg) {
    if (!document.body) return;
    if (reg) currentReg = reg;
    if (reloadScheduled || applying) return;
    if (dismissedWorker) return;
    ensureBanner("");
    pendingWorker = null;
    setBanner("activated", "reload", "新版本已接管当前页面", "刷新到新版", false);
    if (bannerStatus) bannerStatus.textContent = "刷新后加载新版本；未保存的工作区数据不会受影响";
  }

  function waitForWorkerInstalled(reg, timeoutMs) {
    const worker = reg.installing;
    if (!worker) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.removeEventListener("statechange", check);
        resolve();
      };
      const check = () => {
        if (worker.state === "installed" || worker.state === "activating" || worker.state === "activated" || worker.state === "redundant") {
          finish();
        }
      };
      const timer = setTimeout(finish, timeoutMs);
      worker.addEventListener("statechange", check);
      check();
    });
  }

  function waitForControllerChange(timeoutMs) {
    return new Promise((resolve, reject) => {
      if (applyTimer) clearTimeout(applyTimer);
      applyWait = { resolve, reject };
      applyTimer = setTimeout(() => {
        if (!applyWait) return;
        applyWait = null;
        reject(new Error("等待新版 Service Worker 接管超时"));
      }, timeoutMs);
    });
  }

  async function applyUpdate() {
    if (applying || reloadScheduled) return;
    applying = true;
    setBanner("applying", "apply", bannerText ? bannerText.textContent : "发现 HAJIMI Web IDE 新版本", "切换中...", true);
    if (bannerStatus) bannerStatus.textContent = "正在切换到新版，请稍候...";
    try {
      let reg = currentReg;
      if (!reg) reg = await navigator.serviceWorker.getRegistration("./");
      if (!reg) throw new Error("Service Worker 尚未注册");
      let waiting = reg.waiting;
      if (!waiting && reg.installing) {
        await waitForWorkerInstalled(reg, INSTALL_WAIT_MS);
        waiting = reg.waiting;
      }
      if (!waiting) {
        if (sawControllerChange && navigator.serviceWorker.controller !== controllerAtStart) {
          reloadOnce("正在刷新到新版...");
          return;
        }
        throw new Error("新版本尚未下载完成，请稍后重试");
      }
      const switched = waitForControllerChange(APPLY_TIMEOUT_MS);
      waiting.postMessage({ type: "hajimi.pwa.skipWaiting", protocolVersion: 2 });
      await switched;
      reloadOnce("已切换，正在刷新页面...");
    } catch (err) {
      applying = false;
      if (applyTimer) clearTimeout(applyTimer);
      applyWait = null;
      if (!reloadScheduled && banner && banner.isConnected) {
        banner.dataset.hajimiUpdateState = "failed";
        banner.dataset.mode = "apply";
        bannerButton.disabled = false;
        bannerButton.textContent = "重试更新";
        if (bannerStatus) {
          bannerStatus.textContent = (err && err.message ? String(err.message) : "更新切换失败") + "，可重试；当前页面未被刷新";
        }
      }
    }
  }

  function onBannerAction() {
    if (banner && banner.dataset.mode === "reload") {
      reloadOnce("正在刷新到新版...");
      return;
    }
    void applyUpdate();
  }

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    sawControllerChange = true;
    if (applyWait) {
      const waiter = applyWait;
      applyWait = null;
      if (applyTimer) clearTimeout(applyTimer);
      waiter.resolve();
      return;
    }
    if (!hadController) return;
    applying = false;
    showActivatedBanner(currentReg);
  });

  const watchInstalling = (reg, worker) => {
    if (!worker) return;
    const onState = () => {
      if (worker.state === "installed" && navigator.serviceWorker.controller) {
        showUpdateBanner(reg, knownRemoteCommit, worker);
      }
    };
    worker.addEventListener("statechange", onState);
    onState();
  };

  const checkRemoteChannelUpdate = async (reg) => {
    try {
      let remoteInfo = null;
      const buildCommit = typeof window.__HAJIMI_BUILD_COMMIT__ === "string" ? window.__HAJIMI_BUILD_COMMIT__ : "";
      if (buildCommit) {
        const resp = await fetch("./channel.json", { cache: "no-store" });
        if (resp && resp.ok) {
          const info = await resp.json();
          if (info && typeof info.commit === "string" && info.commit) {
            remoteInfo = info;
            knownRemoteCommit = info.commit;
          }
        }
      }
      if (reg && typeof reg.update === "function") await reg.update().catch(() => {});
      if (reg && reg.waiting) {
        showUpdateBanner(reg, remoteInfo ? remoteInfo.commit : knownRemoteCommit);
      } else if (reg && reg.installing) {
        watchInstalling(reg, reg.installing);
      }
    } catch (_) {
      // Offline or channel.json absent in local preview.
    }
  };

  navigator.serviceWorker.getRegistrations().then(async (regs) => {
    const legacy = regs.filter((reg) => {
      const url = (reg.active && reg.active.scriptURL) || (reg.waiting && reg.waiting.scriptURL) || (reg.installing && reg.installing.scriptURL) || "";
      return url.endsWith("/coi-serviceworker.js");
    });
    if (legacy.length > 0) {
      await Promise.all(legacy.map((reg) => reg.unregister().catch(() => false)));
      if (window.crossOriginIsolated === true) {
        window.location.reload();
        return;
      }
    }
    if (typeof navigator.serviceWorker.register !== "function") return;
    const reg = await navigator.serviceWorker.register("./sw-offline.js", { scope: "./" }).catch(() => null);
    if (!reg) return;
    currentReg = reg;
    if (reg.waiting) showUpdateBanner(reg, knownRemoteCommit, reg.waiting);
    if (reg.installing) watchInstalling(reg, reg.installing);
    reg.addEventListener("updatefound", () => {
      watchInstalling(reg, reg.installing);
    });
    navigator.serviceWorker.ready.then((readyReg) => {
      const target = navigator.serviceWorker.controller || readyReg.active;
      if (!target || typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") return;
      const loaded = performance.getEntriesByType("resource")
        .map((entry) => (entry && typeof entry.name === "string" ? entry.name : ""))
        .filter((url) => url.startsWith(window.location.origin) && (url.includes("/out/") || url.includes("/extensions/")));
      if (loaded.length > 0) target.postMessage({ type: "hajimi.pwa.warmup", urls: loaded.slice(0, 120) });
    }).catch(() => {});
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void checkRemoteChannelUpdate(reg);
    });
    setInterval(() => {
      if (document.visibilityState === "visible") void checkRemoteChannelUpdate(reg);
    }, 10 * 60 * 1000);
  }).catch(() => {});
})();
