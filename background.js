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

function loadDomainStore(data) {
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

async function readSettingsSnapshot() {
  await ensureShareState();
  const data = await browser.storage.local.get([
    "globalVolume",
    "useLimiter",
    "maxVolume",
    "debugEnabled",
    "domains",
    "sites",
    "tabCapture", "boostPaused", "excludedDomains"
  ]);
  return { data, store: loadDomainStore(data) };
}

async function getSettings(hostname, tabId = null, snapshot = null) {
  const { data, store } = snapshot ?? await readSettingsSnapshot();
  const resolved = resolveVolumeForDomain(store, hostname);
  const domain = normalizeDomain(hostname);

  const bypass = data.boostPaused === true ||
    (Array.isArray(data.excludedDomains) && data.excludedDomains.includes(domain));
  let temporary = null;
  if (Number.isInteger(tabId) && browser.storage.session) {
    const key = "temporaryVolume:" + tabId;
    const stored = await browser.storage.session.get(key).catch(() => ({}));
    const value = stored[key];
    if (value?.hostname === domain && Number.isFinite(value.volume)) temporary = value.volume;
  }
  return {
    volume: bypass ? 100 : clampVolume(temporary ?? resolved.volume, store.maxVolume),
    boostPaused: data.boostPaused === true,
    excluded: Array.isArray(data.excludedDomains) && data.excludedDomains.includes(domain),
    temporaryVolume: temporary,
    useLimiter: !bypass && (data.useLimiter ?? DEFAULTS.useLimiter),
    maxVolume: store.maxVolume,
    debugEnabled: Boolean(data.debugEnabled),
    hostname: domain,
    volumeScope: bypass ? "bypass" : temporary !== null ? "tab" : resolved.volumeScope,
    useGlobalForDomain: resolved.useGlobalForDomain,
    domainConfigured: resolved.domainConfigured,
    tabCapture: {
      ...DEFAULTS.tabCapture,
      ...data.tabCapture,
      ...(bypass ? { enabled: false } : {})
    },
    tabShare: {
      active: Number.isInteger(tabId) && tabShareActive && tabId === tabShareTargetTabId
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
    const tabSettings = await getSettings(host, tabId);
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

// Session-only target information; do not retain titles or complete URLs on disk.
const SHARE_TARGET_KEY = "tabShareTarget";
let shareStateReady;
let shareOpenQueue = Promise.resolve();

function ensureShareState() {
  if (!shareStateReady) {
    shareStateReady = (async () => {
      if (!browser.storage.session) return;
      const stored = await browser.storage.session.get(SHARE_TARGET_KEY);
      const target = stored[SHARE_TARGET_KEY];
      if (!Number.isInteger(target?.tabId)) return;
      const capture = await findCaptureTab();
      let boundTab;
      try { boundTab = await browser.tabs.get(target.tabId); } catch {}
      if (!capture?.id || !boundTab || boundTab.incognito || safeHostname(boundTab.url) !== target.hostname) {
        await browser.storage.session.remove(SHARE_TARGET_KEY);
        return;
      }
      tabShareTargetTabId = target.tabId;
      tabShareWindowId = capture.windowId ?? null;
      tabShareActive = target.active === true;
    })().catch(() => {});
  }
  return shareStateReady;
}

async function persistShareActive() {
  const stored = await browser.storage.session.get(SHARE_TARGET_KEY);
  const target = stored[SHARE_TARGET_KEY];
  if (target?.tabId === tabShareTargetTabId && Number.isInteger(tabShareTargetTabId)) {
    await browser.storage.session.set({ [SHARE_TARGET_KEY]: { ...target, active: tabShareActive } });
  }
}


async function clearShareTarget() {
  const previous = tabShareTargetTabId;
  tabShareTargetTabId = null;
  tabShareWindowId = null;
  tabShareActive = false;
  tabShareLastError = null;
  await browser.storage.session.remove(SHARE_TARGET_KEY);
  if (previous !== null) await broadcastShareSettings(previous);
}

function serializeShare(operation) {
  const result = shareOpenQueue.then(operation);
  shareOpenQueue = result.catch(() => {});
  return result;
}

function openTabShareWindow(tab) {
  return serializeShare(() => openTabShareWindowLocked(tab));
}

async function openTabShareWindowLocked(tab) {
  await ensureShareState();
  if (!Number.isInteger(tab?.id) || tab.incognito) return { ok: false, reason: "no-tab" };
  const hostname = safeHostname(tab.url);
  if (!hostname) return { ok: false, reason: "unsupported-tab" };

  const existing = await findCaptureTab();
  if (existing?.id) {
    const stored = await browser.storage.session.get(SHARE_TARGET_KEY);
    if (stored[SHARE_TARGET_KEY]?.tabId !== tab.id) {
      return { ok: false, reason: "Close the existing Tab-Share window before changing the target." };
    }
    tabShareTargetTabId = tab.id;
    tabShareWindowId = existing.windowId ?? null;
    await browser.tabs.update(existing.id, { active: true });
    if (existing.windowId) {
      await browser.windows.update(existing.windowId, { focused: true });
    }
    return { ok: true, reason: "reuse-window" };
  }

  tabShareTargetTabId = tab.id;
  tabShareActive = false;
  tabShareLastError = null;
  await browser.storage.session.set({
    [SHARE_TARGET_KEY]: { tabId: tab.id, hostname, active: false }
  });
  try {
    const win = await browser.windows.create({
      url: capturePageUrl(),
      type: "popup",
      width: 460,
      height: 420
    });
    tabShareWindowId = win.id ?? null;
    return { ok: true, reason: "opened" };
  } catch (error) {
    await clearShareTarget();
    throw error;
  }
}

async function notifyCapturePage(settings) {
  await browser.runtime.sendMessage({
    action: "tabShareSettings",
    settings
  }).catch(() => {});
}
browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message.action !== "string") return undefined;
  const tabId = sender?.tab?.id;
  const isCapturePage = sender?.url === capturePageUrl();
  const isPopup = sender?.url === browser.runtime.getURL("popup/popup.html");

  switch (message.action) {
    case "getSettings": {
      const hostname = sender.tab?.url ? safeHostname(sender.tab.url) : null;
      return getSettings(hostname, tabId);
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
    case "getBoostStatusForTab":
      if (!isPopup || !Number.isInteger(message.tabId)) return undefined;
      return (async () => {
        const tab = await browser.tabs.get(message.tabId);
        const current = await getSettings(safeHostname(tab.url), tab.id);
        if (current.volume <= 100) return { state: "off" };
        const frames = await browser.webNavigation.getAllFrames({tabId:tab.id}).catch(() => []);
        const responses = await Promise.all((frames?.length ? frames : [{frameId:0}]).map(
          frame => browser.tabs.sendMessage(tab.id,{action:"getBoostStatus"},{frameId:frame.frameId}).catch(() => null)));
        const state = responses.some(value => value?.boosted) ? "active"
          : responses.some(value => value?.playing) ? "unconfirmed"
          : responses.some(value => value) ? "waiting" : "unconfirmed";
        return {state};
      })();
    case "getPopupTabSettings":
      if (!isPopup || !Number.isInteger(message.tabId)) return undefined;
      return browser.tabs.get(message.tabId).then(tab => getSettings(safeHostname(tab.url), tab.id));
    case "setTemporaryVolume":
      if (!isPopup || !Number.isInteger(message.tabId) || !browser.storage.session) return undefined;
      return (async () => {
        const tab = await browser.tabs.get(message.tabId);
        const hostname = safeHostname(tab.url);
        if (!hostname || hostname !== message.hostname || tab.incognito) return undefined;
        const key = "temporaryVolume:" + tab.id;
        if (message.volume === null) await browser.storage.session.remove(key);
        else if (Number.isFinite(message.volume)) {
          await browser.storage.session.set({[key]:{hostname,volume:message.volume}});
        } else return undefined;
        const next = await getSettings(hostname, tab.id);
        await broadcastTabMessage(tab.id, {action:"settingsChanged",settings:next});
        if (tabShareTargetTabId === tab.id) await notifyCapturePage(next);
        return next;
      })();
    case "getSettingsForHost":
      return getSettings(message.hostname ?? null);
    case "toggleBoostPause":
      if (!isPopup) return undefined;
      return toggleBoostPause();
    case "openTabShare": {
      if (!isPopup) return { ok: false, reason: "unauthorized-sender" };
      const id = message.tabId ?? tabId;
      if (!id) return { ok: false, reason: "no-tab" };
      return browser.tabs.get(id).then(async tab => {
        const config = await getSettings(safeHostname(tab.url),tab.id);
        if (config.volumeScope === "bypass") return {ok:false,reason:"Boost pausiert oder für diese Domain ausgeschaltet."};
        return openTabShareWindow(tab);
      });
    }
    case "tabShareStarted": return serializeShare(async () => {
      await ensureShareState();
      if (!isCapturePage || !Number.isInteger(message.tabId) || message.tabId !== tabShareTargetTabId) return { ok: false };
      tabShareActive = true;
      tabShareLastError = null;
      // Firefox getDisplayMedia captures post-mute output. Muting the
      // source tab silences the boosted stream. Always unmute instead.
      await persistShareActive();
      void unmuteShareTarget(tabShareTargetTabId).then(() => broadcastShareSettings());
      return { ok: true };
    });
    case "tabShareStopped": return serializeShare(async () => {
      await ensureShareState();
      if (!isCapturePage || message.tabId !== tabShareTargetTabId) return { ok: false };
      tabShareActive = false;
      await persistShareActive();
      void broadcastShareSettings();
      return { ok: true };
    });
    case "tabShareFailed": return serializeShare(async () => {
      await ensureShareState();
      if (!isCapturePage || message.tabId !== tabShareTargetTabId) return { ok: false };
      tabShareActive = false;
      tabShareLastError = message.error ?? "unknown";
      await persistShareActive();
      void broadcastShareSettings();
      return { ok: true };
    });
    case "unmuteShareTarget":
      return { ok: false, reason: "automatic-unmute-disabled" };
    case "getTabShareState": return ensureShareState().then(() => {
      if (!isPopup && !isCapturePage) return { active: false, tabId: null, lastError: null };
      return {
        active: tabShareActive,
        tabId: tabShareTargetTabId,
        lastError: tabShareLastError
      };
    });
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

  if (!changes.boostPaused && !changes.excludedDomains && !changes.globalVolume && !changes.useLimiter && !changes.debugEnabled && !changes.domains && !changes.sites && !changes.tabCapture) {
    return;
  }

  Promise.all([browser.tabs.query({}), readSettingsSnapshot()]).then(([tabs, snapshot]) => {
    for (const tab of tabs) {
      if (!tab.id) continue;
      const hostname = tab.url ? safeHostname(tab.url) : null;
      void getSettings(hostname, tab.id, snapshot).then((tabSettings) => {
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
        return getSettings(host, tab.id, snapshot).then((tabSettings) => notifyCapturePage(tabSettings));
      }).catch(() => {});
    }
  });
});

browser.commands?.onCommand?.addListener(command => {
  if (command !== "toggle-boost-pause") return;
  toggleBoostPause().catch(() => {});
});

let pauseWrites = Promise.resolve();
function toggleBoostPause() {
  const operation = pauseWrites.catch(() => {}).then(async () => {
    const { boostPaused } = await browser.storage.local.get("boostPaused");
    await browser.storage.local.set({ boostPaused: !boostPaused });
    if (!boostPaused) {
      await stopAllTabCapture();
      await serializeShare(async () => {
        await ensureShareState();
        if (tabShareWindowId !== null) await browser.windows.remove(tabShareWindowId).catch(() => {});
        if (tabShareTargetTabId !== null) await clearShareTarget();
      });
    }
  });
  pauseWrites = operation;
  return operation;
}

browser.tabs.onRemoved.addListener((tabId) => {
  void browser.storage.session?.remove("temporaryVolume:" + tabId).catch(() => {});
  void stopTabCapture(tabId);
  void serializeShare(async () => {
    await ensureShareState();
    if (tabId === tabShareTargetTabId) return clearShareTarget();
  }).catch(() => {});
});

browser.windows?.onRemoved?.addListener(windowId => {
  void serializeShare(async () => {
    await ensureShareState();
    if (windowId === tabShareWindowId) return clearShareTarget();
  }).catch(() => {});
});

browser.tabs.onUpdated?.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  if (browser.storage.session) {
    const key = "temporaryVolume:" + tabId;
    void browser.storage.session.get(key).then(data => {
      if (data[key] && data[key].hostname !== safeHostname(changeInfo.url)) return browser.storage.session.remove(key);
    }).catch(() => {});
  }
  void serializeShare(async () => {
    await ensureShareState();
    if (tabId !== tabShareTargetTabId) return;
    const stored = await browser.storage.session.get(SHARE_TARGET_KEY);
    if (safeHostname(changeInfo.url) !== stored[SHARE_TARGET_KEY]?.hostname) {
      await clearShareTarget();
    }
  }).catch(() => {});
});

// Remove the former persistent URL/title record on update and browser startup.
function removeLegacyShareTarget() {
  return browser.storage.local.remove(SHARE_TARGET_KEY).catch(() => {});
}
browser.runtime.onInstalled?.addListener(() => { void removeLegacyShareTarget(); });
browser.runtime.onStartup?.addListener(() => { void removeLegacyShareTarget(); });

function safeHostname(url) {
  try {
    return normalizeDomain(new URL(url).hostname);
  } catch {
    return null;
  }
}

// Existing documents keep their current script lifecycle after an update.
// The user may reload a page explicitly to activate updated content scripts.
