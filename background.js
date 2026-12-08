"use strict";

const DEFAULTS = {
  globalVolume: 100,
  useLimiter: false,
  maxVolume: 500,
  debugEnabled: false,
  tabCapture: {
    enabled: false,
    mode: "fallback"
  }
};

function clampVolume(volume, maxVolume) {
  return clampDomainVolume(volume, maxVolume, DEFAULTS.globalVolume);
}

function mergeLegacySites(domains, legacySites, maxVolume) {
  for (const [host, entry] of Object.entries(legacySites ?? {})) {
    const domain = normalizeDomain(host);
    if (!domain || domains[domain]) continue;
    if (entry?.enabled) {
      domains[domain] = mergeDomainEntry(domains[domain], {
        volume: clampVolume(entry.volume, maxVolume),
        useGlobal: false
      });
    }
  }
}

async function loadDomainStore() {
  const data = await browser.storage.local.get(["globalVolume", "maxVolume", "domains", "sites"]);
  const maxVolume = data.maxVolume ?? DEFAULTS.maxVolume;
  const globalVolume = clampVolume(data.globalVolume ?? DEFAULTS.globalVolume, maxVolume);
  const domains = canonicalizeDomainStore(data.domains, maxVolume, globalVolume);

  mergeLegacySites(domains, data.sites, maxVolume);

  return { globalVolume, maxVolume, domains };
}

function resolveVolumeForDomain(store, hostname) {
  const domain = normalizeDomain(hostname);
  const entry = domain ? store.domains[domain] : null;

  if (entry?.useGlobal) {
    return {
      volume: store.globalVolume,
      volumeScope: "global",
      useGlobalForDomain: true,
      domainConfigured: true
    };
  }

  if (entry && entry.useGlobal === false) {
    return {
      volume: entry.volume,
      volumeScope: "domain",
      useGlobalForDomain: false,
      domainConfigured: true
    };
  }

  return {
    volume: store.globalVolume,
    volumeScope: "global-fallback",
    useGlobalForDomain: false,
    domainConfigured: false
  };
}

async function getSettings(hostname) {
  const data = await browser.storage.local.get([
    "globalVolume",
    "useLimiter",
    "maxVolume",
    "debugEnabled",
    "domains",
    "sites",
    "tabCapture"
  ]);

  const store = await loadDomainStore();
  const resolved = resolveVolumeForDomain(store, hostname);
  const domain = normalizeDomain(hostname);

  return {
    volume: clampVolume(resolved.volume, store.maxVolume),
    useLimiter: data.useLimiter ?? DEFAULTS.useLimiter,
    maxVolume: store.maxVolume,
    debugEnabled: Boolean(data.debugEnabled),
    hostname: domain,
    volumeScope: resolved.volumeScope,
    useGlobalForDomain: resolved.useGlobalForDomain,
    domainConfigured: resolved.domainConfigured,
    tabCapture: {
      ...DEFAULTS.tabCapture,
      ...data.tabCapture
    },
    tabShare: {
      active: tabShareActive,
      tabId: tabShareTargetTabId,
      lastError: tabShareLastError
    }
  };
}


let tabShareWindowId = null;
let tabShareTargetTabId = null;
let tabShareActive = false;
let tabShareLastError = null;

async function unmuteShareTarget(tabId = tabShareTargetTabId) {
  if (!tabId) return { ok: false, reason: "no-tab" };
  try {
    await browser.tabs.update(tabId, { muted: false });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error) };
  }
}

async function broadcastShareSettings(tabId = tabShareTargetTabId) {
  if (!tabId) return;
  try {
    const tab = await browser.tabs.get(tabId);
    const host = tab.url ? safeHostname(tab.url) : null;
    const tabSettings = await getSettings(host);
    await broadcastTabMessage(tabId, {
      action: "settingsChanged",
      settings: tabSettings
    });
    await notifyCapturePage(tabSettings);
  } catch {}
}

function capturePageUrl() {
  return browser.runtime.getURL("capture/capture.html");
}

async function findCaptureTab() {
  const url = capturePageUrl();
  const tabs = await browser.tabs.query({ url });
  return tabs[0] ?? null;
}

async function openTabShareWindow(tab) {
  if (!tab?.id) return { ok: false, reason: "no-tab" };
  tabShareTargetTabId = tab.id;
  await browser.storage.local.set({
    tabShareTarget: {
      tabId: tab.id,
      title: tab.title ?? "",
      url: tab.url ?? ""
    }
  });
  void unmuteShareTarget(tab.id);

  const existing = await findCaptureTab();
  if (existing?.id) {
    tabShareWindowId = existing.windowId ?? tabShareWindowId;
    await browser.tabs.update(existing.id, { active: true });
    if (existing.windowId) {
      await browser.windows.update(existing.windowId, { focused: true });
    }
    return { ok: true, reason: "reuse-window" };
  }

  const win = await browser.windows.create({
    url: capturePageUrl(),
    type: "popup",
    width: 460,
    height: 420
  });
  tabShareWindowId = win.id ?? null;
  return { ok: true, reason: "opened" };
}

async function notifyCapturePage(settings) {
  await browser.runtime.sendMessage({
    action: "tabShareSettings",
    settings
  }).catch(() => {});
}
browser.runtime.onMessage.addListener((message, sender) => {
  const tabId = sender.tab?.id;

  switch (message.action) {
    case "getSettings": {
      const hostname = sender.tab?.url ? safeHostname(sender.tab.url) : null;
      return getSettings(hostname);
    }
    case "startTabCapture":
      if (!tabId) return { active: false, reason: "no-tab" };
      return startTabCapture(tabId, message.volume, message.useLimiter);
    case "updateTabCapture":
      if (!tabId) return { active: false, reason: "no-tab" };
      return updateTabCapture(tabId, message.volume, message.useLimiter);
    case "stopTabCapture":
      if (!tabId) return { active: false };
      return stopTabCapture(tabId);
    case "getTabCaptureState": {
      const id = message.tabId ?? tabId;
      if (!id) return { active: false, mutedTab: false };
      return getTabCaptureState(id);
    }
    case "broadcastToTab": {
      const id = message.tabId ?? tabId;
      if (!id || !message.payload) return { delivered: 0 };
      return broadcastTabMessage(id, message.payload).then((delivered) => ({ delivered }));
    }
    case "getSettingsForHost":
      return getSettings(message.hostname ?? null);
    case "openTabShare": {
      const id = message.tabId ?? tabId;
      if (!id) return { ok: false, reason: "no-tab" };
      return browser.tabs.get(id).then((tab) => openTabShareWindow(tab));
    }
    case "tabShareStarted":
      tabShareActive = true;
      tabShareLastError = null;
      tabShareTargetTabId = message.tabId ?? tabShareTargetTabId;
      // Firefox getDisplayMedia captures post-mute output. Muting the
      // source tab silences the boosted stream. Always unmute instead.
      void unmuteShareTarget(tabShareTargetTabId).then(() => broadcastShareSettings());
      return { ok: true };
    case "tabShareStopped":
      tabShareActive = false;
      void unmuteShareTarget(tabShareTargetTabId).then(() => broadcastShareSettings());
      return { ok: true };
    case "tabShareFailed":
      tabShareActive = false;
      tabShareLastError = message.error ?? "unknown";
      void broadcastShareSettings();
      return { ok: true };
    case "unmuteShareTarget":
      return unmuteShareTarget(message.tabId ?? tabShareTargetTabId);
    case "getTabShareState":
      return {
        active: tabShareActive,
        tabId: tabShareTargetTabId,
        lastError: tabShareLastError
      };
    default:
      return undefined;
  }
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;

  if (changes.tabCapture) {
    const next = changes.tabCapture.newValue ?? DEFAULTS.tabCapture;
    if (!next.enabled) {
      void stopAllTabCapture();
    }
  }

  if (!changes.globalVolume && !changes.useLimiter && !changes.debugEnabled && !changes.domains && !changes.sites && !changes.tabCapture && !changes.tabShareTarget) {
    return;
  }

  browser.tabs.query({}).then((tabs) => {
    for (const tab of tabs) {
      if (!tab.id) continue;
      const hostname = tab.url ? safeHostname(tab.url) : null;
      void getSettings(hostname).then((tabSettings) => {
        void broadcastTabMessage(tab.id, {
          action: "settingsChanged",
          settings: tabSettings,
          fromStorage: true
        });
      });
    }
    if (tabShareTargetTabId) {
      void browser.tabs.get(tabShareTargetTabId).then((tab) => {
        const host = tab.url ? safeHostname(tab.url) : null;
        return getSettings(host).then((tabSettings) => notifyCapturePage(tabSettings));
      }).catch(() => {});
    }
  });
});

browser.tabs.onRemoved.addListener((tabId) => {
  void stopTabCapture(tabId);
  if (tabId === tabShareTargetTabId) {
    tabShareTargetTabId = null;
  }
});

function safeHostname(url) {
  try {
    return normalizeDomain(new URL(url).hostname);
  } catch {
    return null;
  }
}

const DRM_TAB_MATCHES = [
  "*://*.netflix.com/*",
  "*://*.disneyplus.com/*",
  "*://*.primevideo.com/*",
  "*://*.amazon.com/*",
  "*://*.hulu.com/*",
  "*://*.max.com/*",
  "*://*.hbomax.com/*",
  "*://*.paramountplus.com/*",
  "*://*.peacocktv.com/*",
  "*://*.apple.com/*"
];

browser.runtime.onInstalled.addListener(() => {
  void browser.tabs.query({ url: DRM_TAB_MATCHES }).then((tabs) => {
    for (const tab of tabs) {
      if (tab.id) void browser.tabs.reload(tab.id);
    }
  });
});
