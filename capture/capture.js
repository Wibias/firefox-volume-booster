"use strict";

const statusEl = document.getElementById("status");
const targetEl = document.getElementById("target-line");
const gainEl = document.getElementById("gain-line");
const startBtn = document.getElementById("start");
const stopBtn = document.getElementById("stop");
const preview = document.getElementById("preview");

let stream = null;
let context = null;
let source = null;
let gainNode = null;
let limiter = null;
let currentGain = 1;
let useLimiter = false;
let targetTabId = null;
let targetHostname = "";
let keepAliveTimer = null;
let shareStarting = false;

function setStatus(text) {
  statusEl.textContent = text;
}

function setGainUi(volumePercent) {
  currentGain = Math.max(0, Number(volumePercent) / 100);
  gainEl.textContent = `Gain: ${Math.round(currentGain * 100)}%`;
  if (gainNode) {
    gainNode.gain.value = currentGain;
  }
}

function setButtons(active) {
  startBtn.disabled = active || targetTabId === null;
  stopBtn.disabled = !active;
}

function wireGraph() {
  if (!source || !gainNode || !context || context.state === "closed") return;
  if (context.state === "suspended") {
    void context.resume().catch(() => {});
  }

  try { source.disconnect(); } catch {}
  try { gainNode.disconnect(); } catch {}
  if (limiter) {
    try { limiter.disconnect(); } catch {}
  }

  source.connect(gainNode);
  if (useLimiter && currentGain > 1.01) {
    if (!limiter) {
      limiter = context.createDynamicsCompressor();
      limiter.threshold.value = 0;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.01;
    }
    gainNode.connect(limiter);
    limiter.connect(context.destination);
    return;
  }
  gainNode.connect(context.destination);
}

function liveTrack() {
  return stream?.getAudioTracks()?.[0] ?? null;
}

function describeLiveState() {
  const track = liveTrack();
  const ctx = context?.state ?? "none";
  const trackState = !track
    ? "no-track"
    : track.readyState === "ended"
      ? "ended"
      : track.muted
        ? "muted"
        : "live";
  return { ctx, trackState, gain: Math.round(currentGain * 100) };
}

function refreshLiveStatus(extra = "") {
  if (!stream || !context) return;
  const { ctx, trackState, gain } = describeLiveState();
  if (trackState === "muted") {
    setStatus(`Captured audio is muted (${gain}%). Unmute the Netflix tab speaker icon.`);
    return;
  }
  if (trackState === "ended") {
    setStatus("Share audio ended. Click Start and enable tab audio.");
    return;
  }
  const suffix = extra ? ` ${extra}` : "";
  setStatus(`Tab audio boosted to ${gain}%. context=${ctx} track=${trackState}.${suffix} Keep this page open.`);
}

function stopKeepAlive() {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

function startKeepAlive() {
  stopKeepAlive();
  keepAliveTimer = setInterval(() => {
    if (!context || !stream) {
      stopKeepAlive();
      return;
    }
    if (context.state === "suspended") {
      void context.resume().catch(() => {});
    }
    if (context.state === "closed") {
      void stopShare("Audio context closed. Click Start to share again.");
      return;
    }
    refreshLiveStatus();
  }, 2000);
}

async function applySettings(settings) {
  if (!settings) return;
  useLimiter = Boolean(settings.useLimiter);
  setGainUi(settings.volume ?? 100);
  wireGraph();
  refreshLiveStatus();
}

async function loadTarget() {
  const data = await browser.storage.session.get("tabShareTarget");
  const target = data.tabShareTarget;
  targetTabId = Number.isInteger(target?.tabId) ? target.tabId : null;
  targetHostname = typeof target?.hostname === "string" ? target.hostname : "";
  targetEl.textContent = targetHostname ? `Target: ${targetHostname}` : "Target unavailable";
  if (!stream && !shareStarting) setButtons(false);
  return targetTabId;
}

async function refreshGainFromTarget() {
  if (!targetHostname) {
    setGainUi(100);
    return;
  }
  const settings = await browser.runtime.sendMessage({
    action: "getSettingsForHost",
    hostname: targetHostname
  });
  await applySettings(settings);
}

function displayMediaOptions() {
  const supported = navigator.mediaDevices.getSupportedConstraints?.() ?? {};
  const audio = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false
  };
  if (supported.suppressLocalAudioPlayback) {
    audio.suppressLocalAudioPlayback = true;
  }
  return {
    video: { frameRate: 1 },
    audio,
    preferCurrentTab: false
  };
}

async function reportShareError(error) {
  const text = String(error?.message || error || "unknown");
  debugLog("tab-share", "failed", { error: text, tabId: targetTabId });
  await browser.runtime.sendMessage({
    action: "tabShareFailed",
    tabId: targetTabId,
    error: text
  }).catch(() => {});
}

async function startShare() {
  // A display-capture picker needs an explicit user gesture. Never start a
  // second picker while one is already open or a share is active.
  if (shareStarting || stream) return;
  shareStarting = true;
  startBtn.disabled = true;
  try {
    const requestedTabId = targetTabId;
    if (!Number.isInteger(requestedTabId)) throw new Error("Capture target is unavailable. Reopen Tab-Share.");
    setStatus("Pick the intended tab or screen, and enable audio if Firefox shows it.");
    stream = await navigator.mediaDevices.getDisplayMedia(displayMediaOptions());
    if (await loadTarget() !== requestedTabId) throw new Error("Capture target changed or closed.");
    const audioTracks = stream.getAudioTracks();
    if (!audioTracks.length) {
      await stopShare("Firefox has no tab audio. Close this window. Boost uses the player instead.");
      await reportShareError("no-audio-tracks");
      return;
    }
  
    preview.srcObject = stream;
    context = new AudioContext();
    if (context.state === "suspended") {
      await context.resume();
    }
    source = context.createMediaStreamSource(stream);
    gainNode = context.createGain();
    await refreshGainFromTarget();
    wireGraph();
  
    const track = audioTracks[0];
    track.addEventListener("ended", () => {
      void stopShare("Share ended.");
    });
    track.addEventListener("mute", () => {
      refreshLiveStatus();
    });
    track.addEventListener("unmute", () => {
      refreshLiveStatus();
    });
    context.addEventListener("statechange", () => {
      if (context?.state === "suspended") {
        void context.resume().catch(() => {});
      }
      refreshLiveStatus();
    });
  
    const settings = track.getSettings?.() ?? {};
    debugLog("tab-share", "started", {
      tabId: targetTabId,
      contextState: context.state,
      trackLabel: track.label,
      trackMuted: track.muted,
      suppressLocal: settings.suppressLocalAudioPlayback ?? null,
      displaySurface: settings.displaySurface ?? null,
      gain: currentGain
    });
  
    setButtons(true);
    startKeepAlive();
    refreshLiveStatus();
    const result = await browser.runtime.sendMessage({
      action: "tabShareStarted",
      tabId: targetTabId
    });
    if (!result?.ok) throw new Error("Capture target is no longer authorized.");
  } catch (error) {
    const text = String(error?.message || error);
    // AudioContext construction/resume or graph setup may fail after capture.
    // Always release every acquired track and reset the preview in that case.
    await stopShare(`Share failed or cancelled: ${text}`);
    await reportShareError(text);
  } finally {
    shareStarting = false;
    setButtons(Boolean(stream));
  }
}

async function stopShare(reason = "Share stopped.") {
  stopKeepAlive();
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
  }
  if (source) {
    try { source.disconnect(); } catch {}
  }
  if (gainNode) {
    try { gainNode.disconnect(); } catch {}
  }
  if (limiter) {
    try { limiter.disconnect(); } catch {}
  }
  if (context) {
    try { await context.close(); } catch {}
  }
  preview.srcObject = null;
  stream = null;
  source = null;
  gainNode = null;
  limiter = null;
  context = null;
  setButtons(false);
  if (reason !== "restarting") {
    setStatus(reason);
    await browser.runtime.sendMessage({
      action: "tabShareStopped",
      tabId: targetTabId
    }).catch(() => {});
  }
}

startBtn.addEventListener("click", () => {
  void startShare();
});
stopBtn.addEventListener("click", () => {
  void stopShare();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && context?.state === "suspended") {
    void context.resume().catch(() => {});
  }
});

browser.runtime.onMessage.addListener((message) => {
  if (message?.action === "tabShareSettings") {
    void applySettings(message.settings);
  }
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.tabShareTarget && !changes.tabShareTarget.newValue) {
    void stopShare("Capture target closed. Reopen Tab-Share.").then(loadTarget).catch(() => {});
    return;
  }
  if (area === "local" && (changes.globalVolume || changes.useLimiter || changes.domains || changes.sites)) {
    void refreshGainFromTarget();
  }
});

void loadTarget().then(refreshGainFromTarget).then(() => {
  startBtn.disabled = targetTabId === null;
  setStatus(targetTabId === null ? "Capture target unavailable. Reopen Tab-Share." : "Click Start, choose the intended source, and enable audio if Firefox shows it.");
}).catch(() => {
  startBtn.disabled = true;
  setStatus("Capture target unavailable. Reopen Tab-Share.");
});
