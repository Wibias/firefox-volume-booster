"use strict";

const tabSessions = new Map();

function tabCaptureCapabilities() {
  const tc = typeof browser !== "undefined" ? browser.tabCapture : undefined;
  return {
    tabCapture: typeof tc,
    methods: tc && typeof tc === "object" ? Object.keys(tc) : [],
    mediaDevices: typeof navigator !== "undefined" && navigator.mediaDevices ? typeof navigator.mediaDevices.getUserMedia : "no-mediaDevices",
    audioContext: typeof AudioContext,
    userAgent: typeof navigator !== "undefined" ? String(navigator.userAgent).slice(0, 120) : "no-navigator"
  };
}

function capabilitySummary() {
  const c = tabCaptureCapabilities();
  return `tabCapture=${c.tabCapture} methods=[${c.methods.join(",")}] getUserMedia=${c.mediaDevices} AudioContext=${c.audioContext} ua=${c.userAgent}`;
}

void loadDebugSetting().then(() => {
  debugLog("tab-capture", "capabilities", tabCaptureCapabilities(), { changeOnly: true });
});

class TabCaptureSession {
  constructor(tabId) {
    this.tabId = tabId;
    this.context = null;
    this.source = null;
    this.gainNode = null;
    this.limiter = null;
    this.stream = null;
    this.mutedTab = false;
    this.useLimiter = true;
    this.starting = null;
  }

  async start(volumePercent, useLimiter) {
    if (this.starting) {
      await this.starting;
      if (this.stream) {
        this.applyGain(volumePercent / 100, useLimiter);
        return { ok: true, reason: "already-started" };
      }
      return { ok: false, reason: "starting-failed" };
    }

    this.starting = this._start(volumePercent, useLimiter);
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  async _start(volumePercent, useLimiter) {
    if (this.stream) {
      this.applyGain(volumePercent / 100, useLimiter);
      return { ok: true };
    }

    try {
      this.stream = await captureTabAudio(this.tabId);
      const tracks = this.stream.getAudioTracks();
      if (!tracks.length) {
        await this.stop();
        return { ok: false, reason: "no-audio-tracks" };
      }

      if (typeof AudioContext === "undefined") {
        await this.stop();
        return { ok: false, reason: "no-audio-context-in-background" };
      }

      this.context = new AudioContext();
      if (this.context.state === "suspended") {
        await this.context.resume();
      }
      if (this.context.state !== "running") {
        await this.stop();
        return { ok: false, reason: "context-not-running" };
      }

      this.source = this.context.createMediaStreamSource(this.stream);
      this.gainNode = this.context.createGain();
      this.applyGain(volumePercent / 100, useLimiter);

      await browser.tabs.update(this.tabId, { muted: true });
      this.mutedTab = true;
      return { ok: true };
    } catch (error) {
      const msg = String(error?.message || error);
      console.warn("[Safe Volume Booster] Tab capture failed:", msg);
      await this.stop();
      return { ok: false, reason: msg };
    }
  }

  applyGain(gain, useLimiter) {
    this.useLimiter = useLimiter;
    if (!this.source || !this.gainNode) return;

    this.rewireLimiter(useLimiter);
    this.gainNode.gain.value = gain;
  }

  rewireLimiter(useLimiter) {
    this.source.disconnect();
    this.gainNode.disconnect();
    if (this.limiter) {
      this.limiter.disconnect();
    }

    if (useLimiter) {
      if (!this.limiter) {
        this.limiter = this.context.createDynamicsCompressor();
        this.limiter.threshold.value = 0;
        this.limiter.knee.value = 0;
        this.limiter.ratio.value = 20;
        this.limiter.attack.value = 0.001;
        this.limiter.release.value = 0.01;
      }

      this.source.connect(this.gainNode);
      this.gainNode.connect(this.limiter);
      this.limiter.connect(this.context.destination);
      return;
    }

    this.source.connect(this.gainNode);
    this.gainNode.connect(this.context.destination);
  }

  async stop() {
    if (this.mutedTab) {
      try {
        await browser.tabs.update(this.tabId, { muted: false });
      } catch {}
      this.mutedTab = false;
    }

    if (this.source) {
      try {
        this.source.disconnect();
      } catch {}
    }

    if (this.gainNode) {
      try {
        this.gainNode.disconnect();
      } catch {}
    }

    if (this.limiter) {
      try {
        this.limiter.disconnect();
      } catch {}
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
    }

    if (this.context) {
      try {
        await this.context.close();
      } catch {}
    }

    this.context = null;
    this.source = null;
    this.gainNode = null;
    this.limiter = null;
    this.stream = null;
  }
}

async function captureTabAudio(tabId) {
  const tc = typeof browser !== "undefined" ? browser.tabCapture : undefined;
  debugLog("tab-capture", "capabilities", tabCaptureCapabilities(), { changeOnly: true });
  if (!tc) {
    throw new Error(`browser.tabCapture API not available on this browser. ${capabilitySummary()}`);
  }

  let firstError = null;

  if (typeof tc.getMediaStreamId === "function") {
    try {
      const streamId = await tc.getMediaStreamId({ targetTabId: tabId });
      const stream = await consumeTabStreamId(streamId);
      debugLog("tab-capture", "stream-path", { path: "getMediaStreamId", ok: true });
      return stream;
    } catch (error) {
      firstError = error;
      debugLog("tab-capture", "stream-path", {
        path: "getMediaStreamId",
        ok: false,
        error: String(error?.message || error)
      });
    }
  }

  if (typeof tc.captureTab === "function") {
    try {
      const stream = await tc.captureTab(tabId, { audio: true, video: false });
      debugLog("tab-capture", "stream-path", { path: "captureTab", ok: true });
      return stream;
    } catch (error) {
      firstError = firstError ?? error;
      debugLog("tab-capture", "stream-path", {
        path: "captureTab",
        ok: false,
        error: String(error?.message || error)
      });
    }
  }

  if (typeof tc.capture === "function") {
    const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id !== tabId) {
      throw new Error("Tab capture requires the target tab to be active.");
    }
    try {
      const stream = await tc.capture({ audio: true, video: false });
      debugLog("tab-capture", "stream-path", { path: "capture", ok: true });
      return stream;
    } catch (error) {
      firstError = firstError ?? error;
      debugLog("tab-capture", "stream-path", {
        path: "capture",
        ok: false,
        error: String(error?.message || error)
      });
    }
  }

  throw firstError ?? new Error("No tabCapture method available on this Firefox build.");
}

async function consumeTabStreamId(streamId) {
  if (typeof navigator === "undefined" || typeof navigator.mediaDevices?.getUserMedia !== "function") {
    throw new Error("navigator.mediaDevices.getUserMedia unavailable in background context.");
  }

  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: { exact: streamId },
      mediaSource: "tab"
    },
    video: false
  });
}

function getSession(tabId) {
  let session = tabSessions.get(tabId);
  if (!session) {
    session = new TabCaptureSession(tabId);
    tabSessions.set(tabId, session);
  }
  return session;
}


async function startTabCapture(tabId, volumePercent, useLimiter) {
  if (volumePercent <= 100) {
    await stopTabCapture(tabId);
    return { active: false, reason: "not-needed" };
  }

  const session = getSession(tabId);
  const result = await session.start(volumePercent, useLimiter);
  return { active: Boolean(result?.ok), reason: result?.reason ?? (result?.ok ? "capture-active" : "capture-failed") };
}

async function updateTabCapture(tabId, volumePercent, useLimiter) {
  if (volumePercent <= 100) {
    await stopTabCapture(tabId);
    return { active: false, reason: "not-needed" };
  }

  const session = tabSessions.get(tabId);
  if (!session?.stream) {
    return startTabCapture(tabId, volumePercent, useLimiter);
  }

  session.applyGain(volumePercent / 100, useLimiter);
  return { active: true, reason: "capture-updated" };
}
async function stopTabCapture(tabId) {
  const session = tabSessions.get(tabId);
  if (!session) return { active: false };

  await session.stop();
  tabSessions.delete(tabId);
  return { active: false };
}

async function stopAllTabCapture() {
  const tabIds = [...tabSessions.keys()];
  await Promise.all(tabIds.map((tabId) => stopTabCapture(tabId)));
}

function getTabCaptureState(tabId) {
  const session = tabSessions.get(tabId);
  return {
    active: Boolean(session?.stream),
    mutedTab: Boolean(session?.mutedTab)
  };
}
