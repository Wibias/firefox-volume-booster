"use strict";

const volumeRange = document.getElementById("volume");
const volumeNumber = document.getElementById("volume-number");
const volumeLabel = document.getElementById("volume-label");
const useGlobalEl = document.getElementById("use-global");
const limiter = document.getElementById("limiter");
const tabCaptureEnabled = document.getElementById("tab-capture-enabled");
const tabCaptureStatus = document.getElementById("tab-capture-status");
const openTabShareBtn = document.getElementById("open-tab-share");
const hostnameEl = document.getElementById("hostname");
const volumeScopeEl = document.getElementById("volume-scope");
const statusEl = document.getElementById("status");
const resetBtn = document.getElementById("reset");
const debugEnabledEl = document.getElementById("debug-enabled");
const debugSnapshotBtn = document.getElementById("debug-snapshot");
const debugOutputEl = document.getElementById("debug-output");

let currentTab = null;
let currentHostname = null;

function getTabCaptureMode() {
  const selected = document.querySelector('input[name="tab-capture-mode"]:checked');
  return selected?.value === "always" ? "always" : "fallback";
}

function setTabCaptureMode(mode) {
  const input = document.querySelector(`input[name="tab-capture-mode"][value="${mode}"]`);
  if (input) input.checked = true;
}

function clamp(value, min, max) {
  const parsed = Number.parseInt(String(value), 10);
  if (Number.isNaN(parsed)) return 100;
  return Math.min(Math.max(parsed, Number(min)), Number(max));
}

function setVolumeUi(value) {
  const parsed = clamp(value, volumeRange.min, volumeRange.max);
  volumeRange.value = String(parsed);
  volumeNumber.value = String(parsed);
  volumeLabel.textContent = `${parsed}%`;
}

function updateVolumeScopeHint(useGlobal, domainConfigured) {
  if (!currentHostname) {
    volumeScopeEl.textContent = "Keine Domain erkannt — globaler Standard.";
    return;
  }

  if (useGlobal) {
    volumeScopeEl.textContent = `Änderungen gelten für Websites mit globalem Standard.`;
    return;
  }

  if (domainConfigured) {
    volumeScopeEl.textContent = `Änderungen gelten nur für diese Website.`;
    return;
  }

  volumeScopeEl.textContent = `${currentHostname} nutzt noch den globalen Standard — Regler legt eine Domain-Einstellung an.`;
}

async function loadDomainStore() {
  const data = await browser.storage.local.get(["globalVolume", "maxVolume", "domains", "sites"]);
  const maxVolume = data.maxVolume ?? 500;
  const globalVolume = clamp(data.globalVolume ?? 100, 0, maxVolume);
  const domains = canonicalizeDomainStore(data.domains, maxVolume, globalVolume);

  for (const [host, entry] of Object.entries(data.sites ?? {})) {
    const domain = normalizeDomain(host);
    if (!domain || domains[domain]) continue;
    if (entry?.enabled) {
      domains[domain] = mergeDomainEntry(domains[domain], {
        volume: clamp(entry.volume, 0, maxVolume),
        useGlobal: false
      });
    }
  }

  return { globalVolume, maxVolume, domains };
}

async function init() {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  currentTab = tabs[0] ?? null;

  try {
    const url = new URL(currentTab.url);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("Keine Website");
    currentHostname = normalizeDomain(url.hostname);
    hostnameEl.textContent = currentHostname;
  } catch {
    currentHostname = null;
    hostnameEl.textContent = "Kein Website-Tab";
    useGlobalEl.disabled = true;
  }

  document.body.dataset.site = currentHostname ? "yes" : "no";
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
  const domain = currentHostname ? store.domains[currentHostname] : null;
  const tabCapture = {
    enabled: false,
    mode: "fallback",
    ...data.tabCapture
  };

  volumeRange.max = String(store.maxVolume);
  volumeNumber.max = String(store.maxVolume);

  const useGlobal = Boolean(domain?.useGlobal);
  const volume = useGlobal
    ? store.globalVolume
    : domain?.volume ?? store.globalVolume;

  setVolumeUi(volume);
  useGlobalEl.checked = useGlobal;
  updateVolumeScopeHint(useGlobal, Boolean(domain && !domain.useGlobal));

  limiter.checked = data.useLimiter ?? false;
  tabCaptureEnabled.checked = tabCapture.enabled;
  setTabCaptureMode(tabCapture.mode);
  debugEnabledEl.checked = Boolean(data.debugEnabled);
  setDebugEnabled(Boolean(data.debugEnabled));

  updateTabCaptureUi();
  updateMediaCount();
  updateStatusLine(volume);
  await initExtraControls();
}

function updateStatusLine() { statusEl.textContent = ""; }

async function saveDebugEnabled(enabled) {
  await browser.storage.local.set({ debugEnabled: enabled });
  setDebugEnabled(enabled);
  statusEl.textContent = enabled
    ? "Debug an — Konsole auf der Video-Seite öffnen (F12)."
    : "Debug aus.";
}

async function fetchDebugSnapshot() {
  if (!currentTab?.id) {
    debugOutputEl.textContent = "Kein aktiver Tab.";
    debugOutputEl.classList.remove("hidden");
    return;
  }

  debugOutputEl.textContent = "Lade…";
  debugOutputEl.classList.remove("hidden");

  try {
    const snapshot = await browser.tabs.sendMessage(currentTab.id, {
      action: "getDebugSnapshot"
    });
    debugOutputEl.textContent = JSON.stringify(snapshot, null, 2);
  } catch (error) {
    debugOutputEl.textContent = [
      "Diagnose fehlgeschlagen.",
      String(error?.message || error),
      "",
      "Häufige Ursachen:",
      "- Seite ist about: / addons: (kein Content Script)",
      "- Video läuft in einem iframe (andere Frame-Antwort)",
      "",
      "Tipp: Debug aktivieren, F12 auf der Video-Seite, nach [Safe Volume Booster] filtern."
    ].join("\n");
  }
}

let saveVolumeTimer = null;

async function saveVolume(volume) {
  const parsed = clamp(volume, volumeRange.min, volumeRange.max);
  setVolumeUi(parsed);

  if (saveVolumeTimer) {
    clearTimeout(saveVolumeTimer);
  }

  saveVolumeTimer = setTimeout(async () => {
    saveVolumeTimer = null;

    if (temporaryVolumeEl?.checked && currentTab?.id && currentHostname) {
      const current = await sendTemporaryVolume(parsed);
      if (!current) throw new Error("Tab ist nicht mehr verfügbar.");
      statusEl.textContent = "Pegel für diesen Tab gespeichert.";
      await refreshBoostStatus();
      return;
    }
    const store = await loadDomainStore();
    const domains = { ...store.domains };

    if (!currentHostname) {
      await browser.storage.local.set({ globalVolume: parsed });
      updateStatusLine(parsed);
      await notifyTabSettings(parsed);
      return;
    }

    if (useGlobalEl.checked) {
      await browser.storage.local.set({
        globalVolume: parsed,
        domains: {
          ...domains,
          [currentHostname]: {
            volume: domains[currentHostname]?.volume ?? parsed,
            useGlobal: true
          }
        }
      });
      updateVolumeScopeHint(true, true);
    } else {
      await browser.storage.local.set({
        domains: {
          ...domains,
          [currentHostname]: {
            volume: parsed,
            useGlobal: false
          }
        }
      });
      updateVolumeScopeHint(false, true);
    }

    updateStatusLine(parsed);
    await notifyTabSettings(parsed);
  }, 120);
}

async function notifyTabSettings(volume) {
  if (!currentTab?.id) return;

  const payload = {
    action: "settingsChanged",
    settings: await getPopupTabSettings()
  };

  await browser.runtime
    .sendMessage({
      action: "broadcastToTab",
      tabId: currentTab.id,
      payload
    })
    .catch(async () => {
      await browser.tabs.sendMessage(currentTab.id, payload).catch(() => {});
    });
}

async function toggleUseGlobal(useGlobal) {
  if (!currentHostname) return;

  const store = await loadDomainStore();
  const domains = { ...store.domains };
  const parsed = clamp(volumeRange.value, volumeRange.min, volumeRange.max);

  if (useGlobal) {
    domains[currentHostname] = {
      volume: domains[currentHostname]?.volume ?? parsed,
      useGlobal: true
    };
    setVolumeUi(store.globalVolume);
    await browser.storage.local.set({ domains });
  } else {
    domains[currentHostname] = {
      volume: domains[currentHostname]?.volume ?? store.globalVolume,
      useGlobal: false
    };
    setVolumeUi(domains[currentHostname].volume);
    await browser.storage.local.set({ domains });
  }

  updateVolumeScopeHint(useGlobal, !useGlobal);
  updateStatusLine(Number(volumeRange.value));
}

async function saveLimiter(enabled) {
  await browser.storage.local.set({ useLimiter: enabled });
}


async function saveTabCaptureSettings() {
  const enabled = tabCaptureEnabled.checked;
  const mode = getTabCaptureMode();
  browser.storage.local.set({ tabCapture: { enabled, mode } });
  updateTabCaptureUi();
}

async function updateTabCaptureUi() {
  const enabled = tabCaptureEnabled.checked;
  const modeInputs = document.querySelectorAll('input[name="tab-capture-mode"]');
  const radioLabels = document.querySelectorAll('.radio');

  radioLabels.forEach((label) => {
    label.classList.toggle('radio-disabled', !enabled);
  });
  modeInputs.forEach((input) => {
    input.disabled = !enabled;
  });

  if (!enabled) {
    const shareState = currentTab?.id
      ? await browser.runtime.sendMessage({ action: "getTabShareState" }).catch(() => ({ active: false }))
      : { active: false };
    tabCaptureStatus.textContent = shareState?.active
      ? "Tab-Share aktiv. Share-Fenster offen halten."
      : "Firefox hat keine tabCapture API. Nutze Tab-Share für Netflix/DRM.";
    return;
  }

  let captureState = { active: false };
  if (currentTab?.id) {
    captureState = await browser.runtime.sendMessage({
      action: "getTabCaptureState",
      tabId: currentTab.id
    }).catch(() => ({ active: false }));
  }

  const shareState = await browser.runtime.sendMessage({
    action: "getTabShareState"
  }).catch(() => ({ active: false }));

  const modeLabel = getTabCaptureMode() === "always" ? "Immer" : "Fallback";
  if (shareState?.active) {
    tabCaptureStatus.textContent = "Tab-Share aktiv. Share-Fenster offen halten.";
    return;
  }
  tabCaptureStatus.textContent = captureState.active
    ? "Tab-Capture aktiv (" + modeLabel + ")."
    : "Tab-Capture nicht verfügbar in Firefox. Nutze Tab-Share für DRM.";
}

async function updateMediaCount() {
  if (!currentTab?.id || !currentHostname) return;

  try {
    const count = await browser.tabs.sendMessage(currentTab.id, { action: "getMediaCount" });
    if (count === 0 && !tabCaptureEnabled.checked && !statusEl.textContent) {
      statusEl.textContent = "Kein Video/Audio auf dieser Domain erkannt.";
    }
  } catch {
    statusEl.textContent = "Seite kann nicht gelesen werden (z. B. about: oder addons:).";
  }
}

volumeRange.addEventListener("input", (event) => {
  void saveVolume(event.target.value);
});

volumeNumber.addEventListener("change", (event) => {
  void saveVolume(event.target.value);
});

limiter.addEventListener("change", (event) => {
  void saveLimiter(event.target.checked);
});

useGlobalEl.addEventListener("change", (event) => {
  void toggleUseGlobal(event.target.checked);
});


tabCaptureEnabled.addEventListener("change", () => {
  updateTabCaptureUi();
  void saveTabCaptureSettings();
});

document.querySelectorAll('input[name="tab-capture-mode"]').forEach((input) => {
  input.addEventListener("change", () => {
    void saveTabCaptureSettings();
  });
});


openTabShareBtn.addEventListener("click", async () => {
  if (!currentTab?.id) {
    statusEl.textContent = "Kein aktiver Tab.";
    return;
  }
  statusEl.textContent = "Öffne Tab-Share…";
  const result = await browser.runtime.sendMessage({
    action: "openTabShare",
    tabId: currentTab.id
  }).catch((error) => ({ ok: false, reason: String(error?.message || error) }));
  statusEl.textContent = result?.ok
    ? "Tab-Share-Fenster offen. Tab wählen und Audio aktivieren."
    : `Tab-Share fehlgeschlagen: ${result?.reason ?? "unbekannt"}`;
});

resetBtn.addEventListener("click", () => {
  void saveVolume(100);
});

debugEnabledEl.addEventListener("change", (event) => {
  void saveDebugEnabled(event.target.checked);
});

debugSnapshotBtn.addEventListener("click", () => {
  void fetchDebugSnapshot();
});

const temporaryVolumeEl = document.getElementById("temporary-volume");
const excludedDomainEl = document.getElementById("exclude-site");
const pauseBoostEl = document.getElementById("pause-boost");
const outputStatus = document.getElementById("actual-boost-status");

function getPopupTabSettings() {
  return browser.runtime.sendMessage({action:"getPopupTabSettings",tabId:currentTab?.id});
}
function sendTemporaryVolume(value) {
  return browser.runtime.sendMessage({action:"setTemporaryVolume",tabId:currentTab?.id,hostname:currentHostname,volume:value});
}
async function refreshBoostStatus() {
  if (!outputStatus || !currentTab?.id) return;
  const labels = {off:"Keine Verstärkung eingestellt.",active:"Verstärkter Audiopfad aktiv.",
    waiting:"Warte auf Wiedergabe.",unconfirmed:"Verstärkung nicht bestätigt."};
  const { boostPaused } = await browser.storage.local.get("boostPaused").catch(() => ({}));
  if (boostPaused === true) {
    outputStatus.textContent = "Boost pausiert (alle Tabs).";
    return;
  }
  if (!currentHostname) {
    outputStatus.textContent = "Kein Audio-Status für diesen Tab.";
    return;
  }
  const result = await browser.runtime.sendMessage({action:"getBoostStatusForTab",tabId:currentTab.id}).catch(() => null);
  const label = labels[result?.state] || labels.unconfirmed;
  if (outputStatus.textContent !== label) outputStatus.textContent = label;
}
async function renderDomainList() {
  const list = document.getElementById("domain-volume-list");
  if (!list) return;
  const store = await loadDomainStore();
  const data = await browser.storage.local.get("excludedDomains");
  const excluded = Array.isArray(data.excludedDomains) ? data.excludedDomains : [];
  const hosts = [...new Set([...Object.keys(store.domains),...excluded])].sort();
  list.replaceChildren(...hosts.map(host => {
    const row = document.createElement("li");
    const entry = store.domains[host];
    row.textContent = host + " · " + (excluded.includes(host) ? "Boost aus" : entry.useGlobal ? "Global" : entry.volume + "%") + " ";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Zurücksetzen";
    remove.addEventListener("click", async () => {
      const defaults = await browser.storage.local.get(["domains","sites","excludedDomains"]);
      const domains = Object.fromEntries(Object.entries(defaults.domains ?? {}).filter(([key]) => normalizeDomain(key) !== host));
      const sites = Object.fromEntries(Object.entries(defaults.sites ?? {}).filter(([key]) => normalizeDomain(key) !== host));
      const excludedDomains = (defaults.excludedDomains ?? []).filter(key => key !== host);
      await browser.storage.local.set({domains,sites,excludedDomains});
      await init();
    });
    row.append(remove);
    return row;
  }));
}
function renderPresets(values) {
  const container = document.getElementById("volume-presets");
  const inputs = document.querySelectorAll("#preset-form input");
  if (!container) return;
  container.replaceChildren(...values.map((value,index) => {
    inputs[index].max = volumeRange.max;
    inputs[index].value = value;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = value + "%";
    button.title = "Anwenden auf den gewählten Bereich";
    button.addEventListener("click", () => void saveVolume(value));
    return button;
  }));
}
async function initExtraControls() {
  if (!pauseBoostEl) return;
  const options = await browser.storage.local.get(["boostPaused","volumePresets"]);
  pauseBoostEl.textContent = options.boostPaused === true ? "Boost fortsetzen" : "Boost pausieren";
  if (currentHostname) {
    const state = await getPopupTabSettings();
    temporaryVolumeEl.checked = state?.temporaryVolume != null;
    useGlobalEl.disabled = temporaryVolumeEl.checked;
    excludedDomainEl.checked = Boolean(state?.excluded);
    if (temporaryVolumeEl.checked) {
      setVolumeUi(state.temporaryVolume);
      statusEl.textContent = "Pegel gilt nur für diesen Tab.";
    }
  } else {
    temporaryVolumeEl.disabled = true;
    excludedDomainEl.disabled = true;
  }
  renderPresets((Array.isArray(options.volumePresets) && options.volumePresets.length === 3
    ? options.volumePresets : [75,100,150]).map(value => clamp(value,volumeRange.min,volumeRange.max)));
  await renderDomainList();
  await refreshBoostStatus();
}
function extraAction(action) {
  return void Promise.resolve().then(action).catch(() => { statusEl.textContent = "Einstellung konnte nicht geändert werden."; });
}
pauseBoostEl?.addEventListener("click", () => extraAction(async () => {
  await browser.runtime.sendMessage({action:"toggleBoostPause"});
  await init();
}));
temporaryVolumeEl?.addEventListener("change", () => extraAction(async () => {
  const result = await sendTemporaryVolume(temporaryVolumeEl.checked ? Number(volumeRange.value) : null);
  if (!result) throw new Error("Tab unavailable");
  await init();
}));
excludedDomainEl?.addEventListener("change", () => extraAction(async () => {
  if (!currentHostname) return;
  const data = await browser.storage.local.get("excludedDomains");
  const domains = new Set(Array.isArray(data.excludedDomains) ? data.excludedDomains : []);
  if (excludedDomainEl.checked) domains.add(currentHostname); else domains.delete(currentHostname);
  await browser.storage.local.set({excludedDomains:[...domains]});
  await init();
}));
document.getElementById("preset-form")?.addEventListener("submit", event => {
  event.preventDefault();
  const values = [...event.currentTarget.querySelectorAll("input")].map(input => clamp(input.value,volumeRange.min,volumeRange.max));
  extraAction(async () => {
    await browser.storage.local.set({volumePresets:values});
    renderPresets(values);
  });
});
void init();
if (outputStatus) window.setInterval(() => { void refreshBoostStatus(); }, 1500);
