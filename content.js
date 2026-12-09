"use strict";

/**
 * Isolated content-script bridge:
 * - page-hook.js + page-boost.js run in MAIN world (manifest, no CSP injection).
 * - Tab-capture fallback stays here.
 */

const EXT_SOURCE = "safe-volume-booster";
const PAGE_SOURCE = "safe-volume-booster-page";
const EXT_VERSION = "1.9.2";

let settings = {
  volume: 100,
  useLimiter: true,
  maxVolume: 500,
  debugEnabled: false,
  tabCapture: {
    enabled: false,
    mode: "fallback"
  },
  tabShare: {
    active: false,
    tabId: null
  }
};

let usingTabCapture = false;
let pageBoostReady = false;
let lastApplySummary = null;
let applyDebounceTimer = null;
let refreshDebounceTimer = null;
let lastRefreshKey = "";
let tabCaptureHardFailUntil = 0;
let tabCaptureUnavailable = false;

const pendingDebugRequests = new Map();
const POST_TARGET = location.origin;

function shouldRunInFrame() {
  // Twitch's internal supervisor iframe has no media and warns on foreign postMessage traffic.
  return location.hostname !== "supervisor.ext-twitch.tv";
}

function postToPage(type, payload = {}) {
  window.postMessage(
    {
      source: EXT_SOURCE,
      type,
      ...payload
    },
    POST_TARGET
  );
}

function syncPageSettings(reason) {
  if (!shouldRunInFrame()) return;

  const effectiveVolume = usingTabCapture ? 100 : settings.volume;

  postToPage("configure", {
    reason,
    debugEnabled: settings.debugEnabled,
    settings: {
      volume: effectiveVolume,
      useLimiter: settings.useLimiter,
      tabShare: { active: Boolean(settings.tabShare?.active) }
    }
  });
}

function refreshKeyForSettings() {
  return JSON.stringify({
    volume: settings.volume,
    useLimiter: settings.useLimiter,
    debugEnabled: settings.debugEnabled,
    tabCapture: settings.tabCapture,
    tabShare: settings.tabShare ?? null
  });
}

async function tryTabCapture(volumePercent, useLimiter, reason, force = false) {
  if (window !== window.top) return false;
  if ((!settings.tabCapture.enabled && !force) || volumePercent <= 100) {
    await stopTabCaptureIfActive();
    return false;
  }
  if (!force && Date.now() < tabCaptureHardFailUntil) {
    return false;
  }

  const action = usingTabCapture ? "updateTabCapture" : "startTabCapture";
  let result;
  try {
    result = await browser.runtime.sendMessage({
      action,
      volume: volumePercent,
      useLimiter,
      reason
    });
  } catch (error) {
    result = { active: false, error: String(error?.message || error) };
  }

  if (!result?.active) {
    const failure = String(result?.reason ?? result?.error ?? "");
    if (/not available|unavailable|no-audio-context|No tabCapture method/i.test(failure)) {
      tabCaptureUnavailable = /not available|No tabCapture method/i.test(failure);
      if (tabCaptureUnavailable) tabCaptureHardFailUntil = Number.MAX_SAFE_INTEGER;
      else { tabCaptureHardFailUntil = Date.now() + 15000; }
    }
  }

  usingTabCapture = Boolean(result?.active);
  debugLog("tab-capture", reason, {
    volumePercent,
    active: usingTabCapture,
    reason: result?.reason ?? result?.error ?? "unknown",
    action
  });
  return usingTabCapture;
}

async function maybeTabCapture(reason) {
  if (window !== window.top) return false;
  if (tabCaptureUnavailable) return false;
  if (typeof isDrmMediaHost === "function" && isDrmMediaHost(location.hostname)) {
    debugLog("tab-share", "drm-host-page-audio-skipped", {
      reason,
      volume: settings.volume,
      tabShareActive: Boolean(settings.tabShare?.active)
    }, {
      changeOnly: true,
      heartbeatMs: 15000,
      signature: `${settings.tabShare?.active ? "on" : "off"}|${settings.volume}`
    });
    return false;
  }
  if (!needsWebAudioBoost()) {
    await stopTabCaptureIfActive();
    return false;
  }

  if (!settings.tabCapture?.enabled) return false;

  const wasActive = usingTabCapture;
  const active = await tryTabCapture(settings.volume, settings.useLimiter, reason);
  if (active !== wasActive) {
    syncPageSettings("tab-capture-toggle");
  }
  return active;
}

async function stopTabCaptureIfActive() {
  if (window !== window.top) return;
  if (!usingTabCapture) return;

  await browser.runtime.sendMessage({ action: "stopTabCapture" });
  usingTabCapture = false;
}

function needsWebAudioBoost() {
  return settings.volume > 100;
}

function buildDebugSnapshot() {
  return new Promise((resolve) => {
    const requestId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const timeout = window.setTimeout(() => {
      pendingDebugRequests.delete(requestId);
      resolve({
        frame: window === window.top ? "top" : "iframe",
        url: location.href.slice(0, 160),
        realm: "content-bridge",
        pageBoostReady,
        settings: {
          volume: settings.volume,
          useLimiter: settings.useLimiter,
          tabCapture: settings.tabCapture
        },
        usingTabCapture,
        needsWebAudioBoost: needsWebAudioBoost(),
        lastApplySummary,
        error: "page debug snapshot timeout"
      });
    }, 1200);

    pendingDebugRequests.set(requestId, (snapshot) => {
      window.clearTimeout(timeout);
      resolve({
        ...snapshot,
        pageBoostReady,
        usingTabCapture,
        needsWebAudioBoost: needsWebAudioBoost(),
        lastApplySummary
      });
    });

    postToPage("get-debug-snapshot", { requestId });
  });
}

async function applyToAllMedia(options = {}) {
  if (!shouldRunInFrame()) return;

  const { reason = "unknown", allowConnect = false } = options;
  postToPage("apply", { allowConnect, reason });
}

function mergeSettings(partial) {
  if (!partial) return;
  settings = {
    ...settings,
    ...partial,
    tabCapture: {
      ...settings.tabCapture,
      ...(partial.tabCapture ?? {})
    }
  };
  if (partial.debugEnabled !== undefined) {
    setDebugEnabled(partial.debugEnabled);
    updateStatusChip(lastApplySummary);
  }
}

async function refreshSettingsFromBackground() {
  try {
    const response = await browser.runtime.sendMessage({ action: "getSettings" });
    if (response) {
      mergeSettings(response);
    }
  } catch {
    // Background not ready yet.
  }
}

async function refreshSettings(partial) {
  if (!shouldRunInFrame()) return;

  if (partial) {
    mergeSettings(partial);
  } else {
    await refreshSettingsFromBackground();
  }

  const refreshKey = refreshKeyForSettings();
  if (refreshKey === lastRefreshKey) {
    return;
  }
  lastRefreshKey = refreshKey;

  if (refreshDebounceTimer) {
    clearTimeout(refreshDebounceTimer);
  }

  refreshDebounceTimer = setTimeout(async () => {
    refreshDebounceTimer = null;
    await maybeTabCapture("settings-changed");
    debugLog("settings", "refresh", { ...settings, extensionVersion: EXT_VERSION }, {
      changeOnly: true,
      signature: refreshKey
    });
    syncPageSettings("settings-changed");

    if (applyDebounceTimer) {
      clearTimeout(applyDebounceTimer);
    }

    applyDebounceTimer = setTimeout(() => {
      applyDebounceTimer = null;
      void applyToAllMedia({ allowConnect: true, reason: "settings-changed" });
    }, 30);
  }, 60);
}

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.origin !== location.origin) return;
  const data = event.data;
  if (!data || data.source !== PAGE_SOURCE) return;

  if (data.type === "boot-ready") {
    pageBoostReady = true;
    debugLog("boot", "page scripts ready (MAIN world)", {
      frame: window === window.top ? "top" : "iframe",
      hook: Boolean(data.hook),
      extensionVersion: EXT_VERSION
    });
    syncPageSettings("boot-ready");
    return;
  }

  if (data.type === "debug") {
    debugLog(data.scope, data.message, data.data, data.options);
    return;
  }

  if (data.type === "url-changed") {
    debugLog("spa", "url changed, refreshing from background", { url: data.url });
    // Re-fetch settings from background to ensure fresh volume for this domain,
    // then sync to page world.  Bypasses lastRefreshKey dedup by clearing it.
    lastRefreshKey = "";
    void refreshSettings().then(() => {
      syncPageSettings("spa-navigation");
      if (applyDebounceTimer) {
        clearTimeout(applyDebounceTimer);
      }
      applyDebounceTimer = setTimeout(() => {
        applyDebounceTimer = null;
        void applyToAllMedia({
          allowConnect: settings.volume !== 100,
          reason: "spa-navigation"
        });
      }, 100);
    });
    return;
  }

  if (data.type === "apply-summary") {
    lastApplySummary = data.summary;
    updateStatusChip(data.summary);
    return;
  }

  if (data.type === "debug-snapshot") {
    const resolve = pendingDebugRequests.get(data.requestId);
    if (resolve) {
      pendingDebugRequests.delete(data.requestId);
      resolve(data.snapshot);
    }
  }
});

browser.runtime.onMessage.addListener((message) => {
  if (message.action === "settingsChanged") {
    void refreshSettings(message.settings ?? null);
    return undefined;
  }

  if (message.action === "getBoostStatus") {
    const playing = [...document.querySelectorAll("video,audio")].some(media =>
      !media.paused && !media.ended && !media.muted && media.volume > 0 && media.readyState >= 2
    );
    const summary = lastApplySummary;
    const matching = summary?.volume === settings.volume &&
      Date.now() - Date.parse(summary.at) < 4000;
    const knownPath = matching && summary.paths?.some(entry =>
      /^(?:hook:(?:media-source-gain|destination-gain)|drm:capture-stream|page-audio:(?:connected|update-gain))$/.test(entry.path));
    return Promise.resolve({ playing, boosted: Boolean(playing && settings.volume > 100 && knownPath) });
  }

  if (message.action === "getMediaCount") {
    return document.querySelectorAll("video, audio").length;
  }

  if (message.action === "getDebugSnapshot") {
    return buildDebugSnapshot();
  }

  return undefined;
});


function updateStatusChip(summary) {
  if (window !== window.top) return;
  const existing = document.getElementById("svb-status-chip");
  if (!isDebugEnabled()) {
    if (existing) existing.remove();
    return;
  }
  if (typeof isDrmMediaHost === "function" && !isDrmMediaHost(location.hostname)) {
    if (existing) existing.remove();
    return;
  }
  const host = document.documentElement;
  if (!host) return;
  let el = existing;
  if (!el) {
    el = document.createElement("div");
    el.id = "svb-status-chip";
    el.setAttribute("data-svb", "status");
    el.style.cssText = "position:fixed;z-index:2147483647;left:8px;bottom:8px;padding:6px 8px;font:12px/1.3 sans-serif;background:#111;color:#fff;border-radius:6px;opacity:.88;pointer-events:none;";
    host.appendChild(el);
  }
  const path = summary?.paths?.[0]?.path ?? lastApplySummary?.paths?.[0]?.path ?? "idle";
  el.textContent = "SVB " + EXT_VERSION + " · " + path;
}
void loadDebugSetting().then(() => refreshSettings());

const spaScan = shouldRunInFrame()
  ? window.setInterval(() => {
      void maybeTabCapture("spa-scan").then(() =>
        applyToAllMedia({
          allowConnect: settings.volume !== 100 || pageBoostReady,
          reason: "spa-scan"
        })
      );
    }, 3000)
  : null;
