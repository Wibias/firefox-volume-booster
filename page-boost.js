"use strict";

(() => {
  if (window.__safeVolumeBoosterPage) return;
  window.__safeVolumeBoosterPage = true;

  const PAGE_SOURCE = "safe-volume-booster-page";
  const EXT_SOURCE = "safe-volume-booster";
  const MARK = "data-safe-volume-booster-page";
  const POST_TARGET = location.origin;

  function shouldRunInFrame() {
    // Twitch's internal supervisor iframe has no media and warns on foreign postMessage traffic.
    return location.hostname !== "supervisor.ext-twitch.tv";
  }

  if (!shouldRunInFrame()) return;

  const graphs = new WeakMap();
  const activeGraphs = new Set();

  let settings = {
    volume: 100,
    useLimiter: true,
    tabShare: { active: false, tabId: null }
  };

  let debugEnabled = false;

  const DEBUG_REPEAT = { changeOnly: true, heartbeatMs: 30000 };
  const DEBUG_HOOK = { changeOnly: true, heartbeatMs: 15000 };

  function stableStringify(value) {
    if (value === undefined) return "";
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  function applySummarySignature(summary) {
    return stableStringify({
      reason: summary.reason,
      volume: summary.volume,
      allowConnect: summary.allowConnect,
      primary: summary.primary,
      mode: summary.mode,
      paths: summary.paths
    });
  }

  /** @type {Map<string, { signature: string, at: number, suppressed: number }>} */
  const logState = new Map();

  function shouldEmitDebugLog(key, signature, options = {}) {
    const { changeOnly = false, minIntervalMs = 0, heartbeatMs = 0 } = options;
    const now = Date.now();
    const prev = logState.get(key);

    if (!prev) {
      logState.set(key, { signature, at: now, suppressed: 0 });
      return { emit: true, suppressed: 0, heartbeat: false };
    }

    if (signature === prev.signature) {
      if (changeOnly) {
        prev.suppressed += 1;
        if (heartbeatMs > 0 && now - prev.at >= heartbeatMs) {
          const suppressed = prev.suppressed;
          prev.at = now;
          prev.suppressed = 0;
          return { emit: true, suppressed, heartbeat: true };
        }
        return { emit: false, suppressed: prev.suppressed, heartbeat: false };
      }

      if (minIntervalMs > 0 && now - prev.at < minIntervalMs) {
        prev.suppressed += 1;
        return { emit: false, suppressed: prev.suppressed, heartbeat: false };
      }
    }

    const suppressed = prev.suppressed;
    logState.set(key, { signature, at: now, suppressed: 0 });
    return { emit: true, suppressed, heartbeat: false };
  }

  function debugLog(scope, message, data, options) {
    if (!debugEnabled) return;

    const key = `${scope}|${message}`;
    const signature = options?.signature ?? stableStringify(data);
    const decision = shouldEmitDebugLog(key, signature, options);
    if (!decision.emit) return;

    window.postMessage(
      {
        source: PAGE_SOURCE,
        type: "debug",
        scope,
        message: decision.heartbeat
          ? `${message} (heartbeat, unchanged)`
          : decision.suppressed > 0
            ? `${message} (+${decision.suppressed} identical suppressed)`
            : message,
        data,
        options
      },
      POST_TARGET
    );
  }

  function mediaLabel(element) {
    const src = (element.currentSrc || element.src || "").slice(-48);
    return `${element.tagName}${element.paused ? ":paused" : ":playing"} vol=${element.volume.toFixed(2)} muted=${element.muted} rs=${element.readyState} ${src}`;
  }

  function isYouTubeHost() {
    return /(^|\.)youtube\.com$/i.test(location.hostname);
  }

  function isTwitchHost() {
    return /(^|\.)twitch\.tv$/i.test(location.hostname);
  }

  function isDrmHost() {
    return /(^|\.)(netflix\.com|disneyplus\.com|primevideo\.com|amazon\.com|hulu\.com|max\.com|hbomax\.com|paramountplus\.com|peacocktv\.com|apple\.com)$/i.test(location.hostname);
  }

  function isInstagramHost() {
    return /(^|\.)instagram\.com$/i.test(location.hostname);
  }

  function walkDocumentRoots(root, visit) {
    visit(root);
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) {
        walkDocumentRoots(element.shadowRoot, visit);
      }
    }
  }

  function queryMediaElements() {
    const elements = [];
    walkDocumentRoots(document, (scope) => {
      for (const element of scope.querySelectorAll("video, audio")) {
        elements.push(element);
      }
    });
    return elements;
  }

  // ── MES-safe (non-patched) Web Audio helpers ──────────────────────────
  // page-hook.js patches AudioNode.prototype.connect/disconnect and
  // AudioContext.prototype.createMediaElementSource.  Our MES fallback must
  // use the originals so the hook counters (sourceGainCount, interceptCount,
  // chainCount) stay clean and don't trigger a premature hook takeover.
  function origConnect(source, destination, output, input) {
    const fn = window.__SVBHook?.origConnect ?? AudioNode.prototype.connect;
    return fn.call(source, destination, output, input);
  }
  function origDisconnect(node) {
    const fn = window.__SVBHook?.origDisconnect ?? AudioNode.prototype.disconnect;
    return fn.call(node);
  }
  function origCreateSource(context, element) {
    const fn = window.__SVBHook?.origCreateMediaElementSource ?? AudioContext.prototype.createMediaElementSource;
    return fn.call(context, element);
  }

 function scoreMediaElement(element) {
   if (!element.isConnected) {
     return -1;
   }

    const minReady = isTwitchHost()
      ? HTMLMediaElement.HAVE_NOTHING
      : HTMLMediaElement.HAVE_METADATA;
    if (element.readyState < minReady && element.paused) {
      return -1;
    }

    let score = 0;
    if (!element.paused) score += 100;
    if (element.classList.contains("html5-main-video")) score += 500;
    if (isYouTubeHost() && element.classList.contains("html5-main-video")) score += 500;
    if (isTwitchHost() && element.tagName === "VIDEO") score += 250;
    if (isInstagramHost() && element.tagName === "VIDEO" && /\/stories\//i.test(location.pathname)) {
      score += 300;
    }

    const rect = element.getBoundingClientRect();
    score += Math.min(rect.width * rect.height / 1000, 200);

    if (element.muted) score -= 50;
    if (element.volume <= 0) score -= 25;

    const graph = graphs.get(element);
    if (graph?.connected) score += 30;

    return score;
  }

  function getPrimaryMediaElement() {
    let best = null;
    let bestScore = -1;

    for (const element of queryMediaElements()) {
      const score = scoreMediaElement(element);
      if (score > bestScore) {
        bestScore = score;
        best = element;
      }
    }

    return best;
  }

  function preferDestinationHook() {
    if (isDrmHost()) return false;
    return typeof window.__SVBHook?.applySettings === "function";
  }

  function isDestinationHookActive() {
    if (isDrmHost()) return false;
    const hook = window.__SVBHook;
    if (!hook) return false;
    if (typeof hook.hasActiveBoostPath === "function") {
      return hook.hasActiveBoostPath();
    }
    // Fallback: never treat bare sourceGainCount as live audio.
    return (hook.interceptCount ?? 0) > 0 || (hook.chains?.size ?? 0) > 0;
  }

  // createMediaElementSource() outputs silence for media that is not
  // CORS-same-origin and reroutes the element's own output into that silent
  // graph, so routing such media through Web Audio mutes the page.
  function cannotRouteThroughWebAudio(element) {
    const source = element?.currentSrc || element?.src || "";
    // Unknown or not-yet-loaded sources keep the conservative behaviour.
    if (!source) return true;
    // blob: URLs are created by the page itself (MediaSource), so they are
    // same-origin and safe to route through Web Audio.
    if (source.startsWith("blob:")) return false;
    // A crossOrigin attribute means the request ran in CORS mode; the media
    // would not have loaded at all without a matching Access-Control-Allow-Origin.
    if (element.crossOrigin) return false;

    let origin = location.origin;
    if (!origin || origin === "null") {
      try {
        origin = new URL(location.href).origin;
      } catch {
        return true;
      }
    }

    try {
      return new URL(source, origin).origin !== origin;
    } catch {
      return true;
    }
  }

  function shouldUseMesFallback(element) {
    // An existing source cannot safely be abandoned when another route appears.
    if (graphs.get(element)?.connected) return true;
    if (window.__SVBHook?.hasElementRoute?.(element)) return false;
    if (isDestinationHookActive()) return false;
    // Instagram, Twitch clips and most CDN players stream progressive media
    // without CORS headers. Live streams and VODs that play through a
    // page-created blob: MediaSource stay boostable.
    if (cannotRouteThroughWebAudio(element)) return false;
    return true;
  }


  class MediaBoostGraph {
   constructor(element) {
     this.element = element;
     this.context = null;
     this.source = null;
     this.gainNode = null;
     this.limiter = null;
     this.connected = false;
     this.failed = false;
     this.failedReason = null;
     this.useLimiter = true;
     this.wiredRoute = null;
     this.lastBoostGain = 1;
     this.lastApplyPath = null;
   }

   readPlayerVolume() {
     const value = Number(this.element?.volume);
     if (!Number.isFinite(value)) return 1;
     return Math.max(0, Math.min(1, value));
   }

    effectiveOutputGain(boostGain) {
      if (this.element.muted) return 0;
      const gain = this.gainNode?.gain?.value ?? boostGain;
      return Number((this.readPlayerVolume() * gain).toFixed(3));
    }

    syncWebAudioGain(boostGain) {
      if (!this.gainNode) return null;
      // Firefox applies the player slider to the source before this node.
      const gain = this.element.muted ? 0 : Math.max(0, boostGain);
      this.lastBoostGain = gain;
      this.gainNode.gain.value = gain;
      return gain;
    }

    shouldUseLimiter(useLimiter, boostGain) {
      return Boolean(useLimiter && boostGain > 1.01);
    }

    async apply(volumePercent, useLimiter, options = {}) {
      const { allowConnect = false } = options;
      this.useLimiter = useLimiter;
      const boostGain = volumePercent / 100;
      const label = mediaLabel(this.element);

      if (!shouldUseMesFallback(this.element)) {
        this.lastApplyPath = "skip:destination-hook-mode";
        debugLog("apply", label, { path: this.lastApplyPath, boostGain, allowConnect });
        return this.lastApplyPath;
      }

      if (this.connected) {
        this.resumeContextIfNeeded();
        const gain = this.syncWebAudioGain(boostGain);
        this.ensureLimiterRouting(useLimiter, boostGain);
        this.lastApplyPath = "page-audio:update-gain";
        debugLog("apply", label, {
          path: this.lastApplyPath,
          boostGain,
          gain,
          effectiveOutput: this.effectiveOutputGain(boostGain),
          limiterActive: this.shouldUseLimiter(useLimiter, boostGain),
          contextState: this.context?.state ?? null,
          allowConnect
        }, {
          changeOnly: true,
          heartbeatMs: 15000,
          signature: stableStringify({
            path: this.lastApplyPath,
            boostGain,
            gain,
            allowConnect,
            muted: this.element.muted,
            playerVolume: this.readPlayerVolume()
          })
        });
        return this.lastApplyPath;
      }

      if (boostGain === 1) {
        this.lastApplyPath = "skip:unity-no-graph-needed";
        debugLog("apply", label, { path: this.lastApplyPath, boostGain, allowConnect });
        return this.lastApplyPath;
      }

      if (!allowConnect) {
        this.lastApplyPath = "skip:needs-page-gesture-to-connect";
        debugLog("apply", label, { path: this.lastApplyPath, boostGain, allowConnect });
        return this.lastApplyPath;
      }

      if (this.failed) {
        this.lastApplyPath = "skip:page-audio-failed-previously";
        debugLog("apply", label, {
          path: this.lastApplyPath,
          failedReason: this.failedReason,
          boostGain
        });
        return this.lastApplyPath;
      }

      if (this.element.paused || this.element.muted ||
          this.element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        return (this.lastApplyPath = "skip:media-not-ready-or-muted");
      }
      const ready = this.ensureWebAudio();
      if (!ready) {
        this.lastApplyPath = "page-audio:connect-failed";
        debugLog("apply", label, {
          path: this.lastApplyPath,
          failedReason: this.failedReason,
          boostGain
        });
        return this.lastApplyPath;
      }

      this.resumeContextIfNeeded();
      const gain = this.syncWebAudioGain(boostGain);
      this.ensureLimiterRouting(useLimiter, boostGain);
      this.lastApplyPath = "page-audio:connected";
      debugLog("apply", label, {
        path: this.lastApplyPath,
        boostGain,
        gain,
        effectiveOutput: this.effectiveOutputGain(boostGain),
        limiterActive: this.shouldUseLimiter(useLimiter, boostGain),
        contextState: this.context?.state ?? null
      }, {
        changeOnly: true,
        heartbeatMs: 15000,
        signature: stableStringify({
          path: this.lastApplyPath,
          boostGain,
          gain,
          contextState: this.context?.state ?? null
        })
      });
      return this.lastApplyPath;
    }

    ensureWebAudio() {
      if (this.connected) return true;
      if (this.failed || !this.element.isConnected || this.element.paused ||
          this.element.muted || this.element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
          !shouldUseMesFallback(this.element)) return false;

      const label = mediaLabel(this.element);
      const hook = window.__SVBHook;
      try {
        if (!this.context) {
          this.context = new AudioContext();
          activeGraphs.add(this);
        }
        // Autoplay may leave resume() pending indefinitely. Never claim a media
        // element until the context runs; later play/scan events can retry.
        this.resumeContextIfNeeded();
        if (this.context.state !== "running") return false;
        if (hook?.hasElementRoute?.(this.element)) {
          this.releaseUnclaimedContext();
          return false;
        }
        this.gainNode = this.context.createGain();
        this.source = origCreateSource(this.context, this.element);
        // Claim and wire synchronously, with no await between the two.
        hook?.registerFallbackRoute?.(this.element);
        this.connected = true;
        this.wiredRoute = null;
        this.syncWebAudioGain(settings.volume / 100);
        this.ensureLimiterRouting(this.useLimiter, settings.volume / 100);
        debugLog("page-audio", `${label} connected`, { contextState: this.context.state });
        return true;
      } catch (error) {
        this.failed = true;
        this.failedReason = String(error?.message || error);
        // A claimed element must keep an output path even if limiter setup fails.
        if (this.source) {
          try {
            origDisconnect(this.source);
            origConnect(this.source, this.context.destination);
            this.wiredRoute = null;
          } catch {}
        } else {
          this.releaseUnclaimedContext();
        }
        debugLog("page-audio", `${label} connect error`, { error: this.failedReason });
        return false;
      }
    }

    releaseUnclaimedContext() {
      if (this.source) return;
      const context = this.context;
      this.context = null;
      this.resumePending = null;
      activeGraphs.delete(this);
      if (context && context.state !== "closed") void context.close().catch(() => {});
    }

   ensureLimiterRouting(useLimiter, boostGain) {
     if (!this.source || !this.gainNode) return;

     const limiterActive = this.shouldUseLimiter(useLimiter, boostGain);
     const routeKey = limiterActive ? "limited" : "direct";
     if (this.wiredRoute === routeKey) return;

      origDisconnect(this.source);
      origDisconnect(this.gainNode);
     if (this.limiter) {
        origDisconnect(this.limiter);
     }

     if (limiterActive) {
       if (!this.limiter) {
         this.limiter = this.context.createDynamicsCompressor();
       }
       this.limiter.threshold.value = 0;
       this.limiter.knee.value = 0;
       this.limiter.ratio.value = 20;
       this.limiter.attack.value = 0.001;
       this.limiter.release.value = 0.01;

        origConnect(this.source, this.gainNode);
        origConnect(this.gainNode, this.limiter);
        origConnect(this.limiter, this.context.destination);
     } else {
        origConnect(this.source, this.gainNode);
        origConnect(this.gainNode, this.context.destination);
     }

      this.wiredRoute = routeKey;
      debugLog("route", mediaLabel(this.element), { routeKey, boostGain, limiterActive });
    }

    resetIfStale() {
      // DOM detachment/visibility is not proof of disposal. SPA players reuse
      // media elements; do not close a context after a source has been claimed.
      if (this.element.isConnected) {
        if (!this.source && window.__SVBHook?.hasElementRoute?.(this.element)) this.releaseUnclaimedContext();
        return;
      }
      if (!this.source) this.releaseUnclaimedContext();
      else activeGraphs.delete(this);
    }

    resumeContextIfNeeded() {
      const context = this.context;
      if (!context || context.state !== "suspended" || this.resumePending) return;
      const pending = Promise.resolve(context.resume());
      this.resumePending = pending;
      void pending.then(() => {
        if (this.context !== context || context.state !== "running") return;
        debugLog("page-audio", "AudioContext resumed", { state: context.state });
        if (!this.connected && this.element.isConnected && !this.element.paused && !this.element.muted &&
            settings.volume > 0 && settings.volume !== 100) {
          void applyToAllMedia({ allowConnect: true, reason: "audio-context-resumed" });
        }
      }, error => {
        debugLog("page-audio", "AudioContext resume failed", { error: String(error?.message || error) });
      }).finally(() => {
        if (this.resumePending === pending) this.resumePending = null;
      });
    }

    isActiveMedia() {
      return !this.element.paused || this.connected;
    }

    toDebugState() {
      return {
        label: mediaLabel(this.element),
        connected: this.connected,
        failed: this.failed,
        failedReason: this.failedReason,
        lastApplyPath: this.lastApplyPath,
        contextState: this.context?.state ?? null,
        gain: this.gainNode?.gain?.value ?? null,
        effectiveOutput: this.connected ? this.effectiveOutputGain(this.lastBoostGain) : null,
        wiredRoute: this.wiredRoute,
        marked: this.element.hasAttribute(MARK),
        realm: "page"
      };
    }
  }

  const drmTaps = new WeakMap();

  function captureStreamFrom(element) {
    const fn = element.captureStream || element.mozCaptureStream;
    if (typeof fn !== "function") return null;
    try {
      return fn.call(element);
    } catch {
      return null;
    }
  }

  class DrmStreamTap {
    constructor(element) {
      this.element = element;
      this.stream = null;
      this.context = null;
      this.source = null;
      this.gainNode = null;
      this.failed = false;
      this.failedReason = null;
    }

    resumeContextIfNeeded() {
      const context = this.context;
      if (!context || context.state !== "suspended" || this.resumePending) return;
      const pending = Promise.resolve(context.resume());
      this.resumePending = pending;
      void pending.catch(() => {}).finally(() => {
        if (this.resumePending === pending) this.resumePending = null;
      });
    }

    setGain(volumePercent) {
      if (!this.gainNode) return;
      this.gainNode.gain.value = Math.max(0, Number(volumePercent) / 100);
    }

    async connect(volumePercent) {
      if (this.failed) return false;
      if (this.gainNode) {
        this.setGain(volumePercent);
        if (this.context?.state === "suspended") {
          this.resumeContextIfNeeded();
        }
        return this.context?.state === "running";
      }

      await waitForPlayback(this.element);
      this.stream = captureStreamFrom(this.element);
      if (!this.stream) {
        this.failed = true;
        this.failedReason = "no-captureStream";
        return false;
      }

      let tracks = this.stream.getAudioTracks();
      if (!tracks.length) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        tracks = this.stream.getAudioTracks();
      }
      if (!tracks.length) {
        this.failed = true;
        this.failedReason = "captureStream-no-audio";
        return false;
      }

      try {
        this.context = new AudioContext();
        if (this.context.state === "suspended") {
          this.resumeContextIfNeeded();
        }
        this.source = this.context.createMediaStreamSource(this.stream);
        this.gainNode = this.context.createGain();
        this.setGain(volumePercent);
        this.source.connect(this.gainNode);
        this.gainNode.connect(this.context.destination);
        tracks[0].addEventListener("ended", () => {
          this.failed = true;
          this.failedReason = "capture-track-ended";
        });
        return this.context.state === "running";
      } catch (error) {
        this.failed = true;
        this.failedReason = String(error?.message || error);
        return false;
      }
    }
  }

  function getDrmTap(element) {
    let tap = drmTaps.get(element);
    if (!tap) {
      tap = new DrmStreamTap(element);
      drmTaps.set(element, tap);
    }
    return tap;
  }

  async function applyDrmCaptureStream(reason) {
    const element = getPrimaryMediaElement();
    if (!element) {
      return { path: "drm:no-media", ok: false };
    }
    const tap = getDrmTap(element);
    if (tap.failed && reason === "gesture:play") {
      tap.failed = false;
      tap.failedReason = null;
      tap.stream = null;
      tap.source = null;
      tap.gainNode = null;
      tap.context = null;
    }
    const ok = await tap.connect(settings.volume);
    debugLog("apply", "drm-capture-stream", {
      reason,
      ok,
      failedReason: tap.failedReason,
      volume: settings.volume,
      contextState: tap.context?.state ?? null,
      label: mediaLabel(element)
    }, {
      changeOnly: true,
      heartbeatMs: 15000,
      signature: `${ok}|${tap.failedReason}|${settings.volume}`
    });
    return {
      path: ok ? "drm:capture-stream" : tap.gainNode && tap.context?.state === "suspended" ? "drm:waiting-for-context" : `drm:${tap.failedReason || "failed"}`,
      pending: Boolean(!ok && tap.gainNode && tap.context?.state === "suspended"),
      ok,
      label: mediaLabel(element)
    };
  }


  function waitForPlayback(element) {
    if (!element.paused && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      let timer;
      const done = () => {
        clearTimeout(timer);
        element.removeEventListener("playing", done);
        element.removeEventListener("canplay", done);
        resolve();
      };

      element.addEventListener("playing", done, { once: true });
      element.addEventListener("canplay", done, { once: true });
      timer = setTimeout(done, 5000);
    });
  }

  function getGraph(element) {
    let graph = graphs.get(element);
    if (!graph) {
      graph = new MediaBoostGraph(element);
      graphs.set(element, graph);
    }
    return graph;
  }

  function pruneStaleGraphs() {
    const primary = getPrimaryMediaElement();
    for (const graph of activeGraphs) {
      graph.resetIfStale(primary);
    }
    return primary;
  }

  function collectMediaElements() {
    const elements = new Set();
    const primary = getPrimaryMediaElement();
    if (primary) elements.add(primary);

    for (const element of queryMediaElements()) {
      if (element.isConnected) elements.add(element);
    }

    return [...elements];
  }

  // Some embedded players skip the early volume setter hook. Ignore a
  // rapid reset to full volume there unless a new user input preceded it.
  const guardFrameLevel = window !== window.top && !window.__SVBHook?.hasRecentTrustedInput;
  let inputSequence = 0;
  if (guardFrameLevel) {
    const noteInput = event => {
      if (event.isTrusted && (event.type !== "pointermove" || event.buttons)) inputSequence++;
    };
    for (const type of ["pointerdown", "pointermove", "keydown", "input", "wheel"]) {
      document.addEventListener(type, noteInput, { capture: true, passive: true });
    }
  }

  function hookMediaElement(element) {
    if (element.hasAttribute(MARK)) return;
    element.setAttribute(MARK, "1");
    debugLog("media", "hooked", { label: mediaLabel(element) });

   const resyncGain = () => {
     if (!shouldUseMesFallback(element)) return;
     const current = getGraph(element);
     if (!current.connected) return;
     current.syncWebAudioGain(settings.volume / 100);
   };

   let lastLevel = element.volume;
   let lastChange = -Infinity;
   let lastInput = inputSequence;
   const onVolumeChange = () => {
    if (!shouldUseMesFallback(element)) return;
    const current = getGraph(element);
    if (guardFrameLevel && (current.connected || settings.volume !== 100) && element.volume !== lastLevel) {
      const now = Date.now();
      if (element.volume === 1 && lastInput === inputSequence && now - lastChange < 300) {
        element.volume = lastLevel;
        return;
      }
      lastLevel = element.volume;
      lastChange = now;
      lastInput = inputSequence;
    }
    if (!current.connected) {
      if (!element.muted && settings.volume !== 100) void applyToAllMedia({ allowConnect: true, reason: "media:volumechange" });
      return;
    }
    resyncGain();
    debugLog(
      "media",
      "volumechange",
      { label: mediaLabel(element), muted: element.muted, gain: current.gainNode?.gain?.value },
      {
        changeOnly: true,
        signature: stableStringify({
          label: mediaLabel(element),
          muted: element.muted,
          volume: element.volume,
          gain: current.gainNode?.gain?.value
        })
      }
    );
  };
    element.addEventListener("volumechange", onVolumeChange);
    element.addEventListener("playing", resyncGain);
    element.addEventListener("loadeddata", resyncGain);
  }

  async function boostElement(element, options = {}) {
    if (!element.isConnected) return null;
    hookMediaElement(element);
    if (!shouldUseMesFallback(element)) return null;

    const graph = getGraph(element);
    if (graph.connected) activeGraphs.add(graph);
    if (!graph.isActiveMedia() && !graph.connected) {
      return null;
    }

    const path = await graph.apply(settings.volume, settings.useLimiter, options);
    if (settings.volume === 0 && !graph.connected) {
      window.__SVBHook?.muteUntilReset?.(element);
    }
    return path;
  }

  async function applyViaDestinationHook() {
    const hook = window.__SVBHook;
    if (!hook?.applySettings) return null;

    let result;
    try {
      result = hook.applySettings({
        volume: settings.volume,
        useLimiter: settings.useLimiter
      });
    } catch (error) {
      debugLog("apply", "destination-hook applySettings threw", { error: String(error?.message || error) });
      return null;
    }

    const hookState = hook.getDebugState?.() ?? {};
    // sourceGainCount alone means MES was claimed but may be silent (suspended).
    const active =
      typeof hook.hasActiveBoostPath === "function" ? hook.hasActiveBoostPath() :
      ((hook.interceptCount ?? 0) > 0 || (hookState.chainCount ?? 0) > 0 || Boolean(hook.hasLiveProactive?.()));

    if (!active && settings.volume > 100 && !isDrmHost()) {
      const primary = getPrimaryMediaElement();
      if (primary) {
        hook.tryProactiveBoost?.(primary);
      } else {
        hook.tryProactiveBoost?.();
      }
    }

    let resultAfter;
    try {
      resultAfter = hook.applySettings({
        volume: settings.volume,
        useLimiter: settings.useLimiter
      });
    } catch (error) {
      debugLog("apply", "destination-hook applySettings(2) threw", { error: String(error?.message || error) });
      return null;
    }

    const hookStateAfter = hook.getDebugState?.() ?? {};
    // Hook is only active if audio can actually flow.
    const hookConnected =
      typeof hook.hasActiveBoostPath === "function" ? hook.hasActiveBoostPath() :
      ((hook.interceptCount ?? 0) > 0 || (hookStateAfter.chainCount ?? 0) > 0 || Boolean(hook.hasLiveProactive?.()));
    const activeAfter = hookConnected;

    let path;
    if (activeAfter) {
      path =
        settings.volume > 100
          ? (hook.sourceGainCount ?? 0) > 0
            ? "hook:media-source-gain"
            : "hook:destination-gain"
          : "hook:unity";
    } else if ((hook.sourceGainCount ?? 0) > 0) {
      path = "hook:claimed-but-silent";
    } else {
      path = settings.volume > 100 ? "hook:waiting-for-site-audio-graph" : "hook:idle";
    }


    debugLog(
      "apply",
      "destination-hook",
      {
        path,
        volume: settings.volume,
        boostGain: resultAfter?.boostGain,
        interceptCount: resultAfter?.interceptCount,
        sourceGainCount: resultAfter?.sourceGainCount,
        chainCount: hookStateAfter.chainCount ?? 0,
        useLimiter: settings.useLimiter
      },
      {
        ...DEBUG_HOOK,
        signature: stableStringify({
          path,
          volume: settings.volume,
          boostGain: resultAfter?.boostGain,
          interceptCount: resultAfter?.interceptCount,
          sourceGainCount: resultAfter?.sourceGainCount,
          chainCount: hookStateAfter.chainCount ?? 0
        })
      }
    );

    return path;
  }

  // One running pass and one coalesced follow-up. All event entry points use
  // this scheduler; a failed pass cannot strand the queue.
  let pendingApply = null;
  let applyRunning = false;
  async function applyToAllMedia(options = {}) {
    pendingApply = { ...options, allowConnect: Boolean(options.allowConnect || pendingApply?.allowConnect) };
    if (applyRunning) return;
    applyRunning = true;
    try {
      while (pendingApply) {
        const next = pendingApply;
        pendingApply = null;
        try { await runApplyPass(next); }
        catch (error) { debugLog("apply", "pass failed", { error: String(error?.message || error) }); }
      }
    } finally { applyRunning = false; }
  }

  // Keep the early hook available for MSE players that build their graph
  // before settings arrive. A neutral, untouched page does not need DOM
  // scans or media claiming on every event. Once used, keep the normal
  // path so resetting to 100% still restores managed graphs.
  let hasProcessedAudio = false;

  async function runApplyPass(options = {}) {
    const { reason = "unknown" } = options;
    if (!hasProcessedAudio && settings.volume === 100 && !settings.useLimiter) return;
    hasProcessedAudio = true;
    if (isDrmHost() && settings.volume > 100) {
      const drm = await applyDrmCaptureStream(options.reason ?? "unknown");
      debugLog("apply", "drm-host-needs-tab-share", {
        host: location.hostname,
        volume: settings.volume,
        reason: options.reason ?? "unknown",
        tabShareActive: Boolean(settings.tabShare?.active),
        captureStream: drm.path
      }, {
        changeOnly: true,
        heartbeatMs: 30000,
        signature: `${location.hostname}|${settings.volume}|${settings.tabShare?.active ? "on" : "off"}|${drm.path}`
      });
      if (drm.ok || drm.pending) {
        const summary = {
          at: new Date().toISOString(),
          reason: options.reason ?? "unknown",
          allowConnect: Boolean(options.allowConnect),
          volume: settings.volume,
          primary: drm.label,
          paths: [{ label: drm.label, path: drm.path, primary: true }],
          tabShareActive: Boolean(settings.tabShare?.active),
          mode: "drm-capture-stream"
        };
        debugLog("apply-all", options.reason ?? "unknown", summary, {
          ...DEBUG_REPEAT,
          signature: applySummarySignature(summary)
        });
        window.postMessage({ source: PAGE_SOURCE, type: "apply-summary", summary }, location.origin);
        return summary;
      }
    }

    if (preferDestinationHook()) {
     const hookPath = await applyViaDestinationHook();
     const hook = window.__SVBHook;
      const hookActive = isDestinationHookActive();

      if (hookActive) {
        pruneStaleGraphs();
        // Destination hook and existing MES graphs may belong to different media.
        for (const element of queryMediaElements()) {
          hookMediaElement(element);
          const graph = graphs.get(element);
          if (graph?.connected) {
            activeGraphs.add(graph);
            await graph.apply(settings.volume, settings.useLimiter, options);
          }
        }
        const summary = {
          at: new Date().toISOString(),
          reason,
          allowConnect: Boolean(options.allowConnect),
          volume: settings.volume,
          primary: getPrimaryMediaElement() ? mediaLabel(getPrimaryMediaElement()) : null,
          paths: [{ label: "destination-hook", path: hookPath }],
          mode: "destination-hook"
        };
        debugLog("apply-all", reason, summary, {
          ...DEBUG_REPEAT,
          signature: applySummarySignature(summary)
        });
        window.postMessage({ source: PAGE_SOURCE, type: "apply-summary", summary }, location.origin);
        return summary;
      }

      debugLog(
        "apply",
        "destination-hook-idle-falling-back-to-mes",
        {
          hookPath,
          volume: settings.volume,
          hasPrimary: Boolean(getPrimaryMediaElement()),
          allowConnect: Boolean(options.allowConnect),
          sourceGainCount: hook?.sourceGainCount ?? 0,
          interceptCount: hook?.interceptCount ?? 0
        },
        {
          ...DEBUG_HOOK,
          signature: stableStringify({
            hookPath,
            volume: settings.volume,
            hasPrimary: Boolean(getPrimaryMediaElement()),
            allowConnect: Boolean(options.allowConnect)
          })
        }
      );
    }

    const paths = [];
    // When the destination hook was idle and a playing element exists, force
    // allowConnect for the MES path so it can try to create the audio graph.
   const primary = pruneStaleGraphs();
   const mesOptions =
     primary && (settings.volume !== 100 || options.allowConnect)
       ? { ...options, allowConnect: true }
       : options;

    const media = collectMediaElements();

    if (primary && mesOptions.allowConnect && settings.volume !== 100) {
      const primaryPath = await boostElement(primary, mesOptions);
      if (primaryPath) {
        paths.push({ label: mediaLabel(primary), path: primaryPath, primary: true });
      }
    }

    for (const element of media) {
      if (element === primary && paths.some((entry) => entry.primary)) continue;
      const path = await boostElement(element, mesOptions);
      if (path) {
        paths.push({ label: mediaLabel(element), path });
      }
    }

    for (const graph of activeGraphs) {
      if (!graph.connected || !graph.element.isConnected || media.includes(graph.element)) continue;
      const label = mediaLabel(graph.element);
      const path = await graph.apply(settings.volume, settings.useLimiter, mesOptions);
      if (path) {
        paths.push({ label, path, via: "active-graph" });
      }
    }

    const summary = {
      at: new Date().toISOString(),
      reason,
      allowConnect: Boolean(mesOptions.allowConnect),
      volume: settings.volume,
      primary: primary ? mediaLabel(primary) : null,
      paths,
      tabShareActive: Boolean(settings.tabShare?.active)
    };

    const repeatReasons = new Set([
      "spa-scan",
      "spa-navigation",
      "spa-nav-immediate",
      "mutation:new-media"
    ]);
    const repeatPrefix = reason.startsWith("spa-nav-retry:");
    debugLog(
      "apply-all",
      reason,
      summary,
      repeatReasons.has(reason) || repeatPrefix
        ? { ...DEBUG_REPEAT, signature: applySummarySignature(summary) }
        : undefined
    );

    window.postMessage(
      {
        source: PAGE_SOURCE,
        type: "apply-summary",
        summary
      },
      POST_TARGET
    );

    return summary;
  }

  function buildDebugSnapshot() {
    const media = [];
    for (const element of queryMediaElements()) {
      media.push(getGraph(element).toDebugState());
    }

    const primary = getPrimaryMediaElement();

    return {
      frame: window === window.top ? "top" : "iframe",
      url: location.href.slice(0, 160),
      realm: "page",
      settings,
      hook: window.__SVBHook?.getDebugState?.() ?? null,
      primary: primary ? mediaLabel(primary) : null,
      mediaCount: media.length,
      media
    };
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== EXT_SOURCE) return;

    switch (data.type) {
      case "configure": {
        const wasSilent = settings.volume === 0;
        settings = {
          ...settings,
          ...(data.settings ?? {})
        };
        if (wasSilent && settings.volume > 0) window.__SVBHook?.releaseTemporaryMutes?.();
        debugEnabled = Boolean(data.debugEnabled);
        const reason = data.reason ?? "configure";
        const allowConnect =
          reason === "settings-changed" ||
          reason === "boot-ready" ||
          reason === "spa-navigation" ||
          settings.volume !== 100;
        void applyToAllMedia({
          allowConnect,
          reason
        });
        break;
      }

      case "apply":
        void applyToAllMedia({
          allowConnect: Boolean(data.allowConnect),
          reason: data.reason ?? "apply"
        });
        break;

      case "get-debug-snapshot": {
        const snapshot = buildDebugSnapshot();
        window.postMessage(
          {
            source: PAGE_SOURCE,
            type: "debug-snapshot",
            requestId: data.requestId,
            snapshot
          },
          POST_TARGET
        );
        break;
      }

      default:
        break;
    }
  });

  document.addEventListener(
    "play",
    (event) => {
      if (!(event.target instanceof HTMLMediaElement)) return;
      void applyToAllMedia({ allowConnect: true, reason: "gesture:play" });
    },
    true
  );

  for (const type of ["playing", "loadeddata"]) {
    document.addEventListener(type, event => {
      if (event.target instanceof HTMLMediaElement) {
        void applyToAllMedia({ allowConnect: true, reason: `media:${type}` });
      }
    }, true);
  }

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (target instanceof HTMLButtonElement || target instanceof HTMLInputElement) {
        void applyToAllMedia({ allowConnect: true, reason: "gesture:click" });
        return;
      }
      if (target instanceof Element && target.closest("video, audio")) {
        void applyToAllMedia({ allowConnect: true, reason: "gesture:click" });
      }
    },
    true
  );

  debugLog("boot", "page boost ready", {
    extensionVersion: "1.9.3",
    href: location.href.slice(0, 120),
    hook: Boolean(window.__SVBHook)
  });

  window.postMessage(
    {
      source: PAGE_SOURCE,
      type: "boot-ready",
      hook: Boolean(window.__SVBHook)
    },
    POST_TARGET
  );
  // ── SPA navigation detection ───────────────────────────────────────────
  let _svbLastUrl = location.href;
  let _svbSpaRetryTimers = [];

  function _svbClearSpaRetries() {
    for (const t of _svbSpaRetryTimers) clearTimeout(t);
    _svbSpaRetryTimers = [];
  }

  function _svbOnUrlChange() {
    const current = location.href;
    if (current === _svbLastUrl) return;
    _svbLastUrl = current;

    debugLog("spa", "url changed", { url: current.slice(0, 120) });

    // Signal content script to refresh settings from background and re-sync
    window.postMessage(
      { source: PAGE_SOURCE, type: "url-changed", url: current },
      POST_TARGET
    );

    // Directly re-apply in page world immediately AND with retries.
    // New <video> elements may appear 500ms-2s after URL change.
    _svbClearSpaRetries();
    void applyToAllMedia({ allowConnect: true, reason: "spa-nav-immediate" });
    for (const delay of [200, 500, 1000, 2000, 3500]) {
      const t = setTimeout(() => {
        void applyToAllMedia({ allowConnect: true, reason: "spa-nav-retry:" + delay });
      }, delay);
      _svbSpaRetryTimers.push(t);
    }
  }

  const _origPushState = history.pushState;
  history.pushState = function (...args) {
    _origPushState.apply(this, args);
    setTimeout(_svbOnUrlChange, 0);
  };

  const _origReplaceState = history.replaceState;
  history.replaceState = function (...args) {
    _origReplaceState.apply(this, args);
    setTimeout(_svbOnUrlChange, 0);
  };

  window.addEventListener("popstate", () => setTimeout(_svbOnUrlChange, 0));
  window.addEventListener("hashchange", () => setTimeout(_svbOnUrlChange, 0));

  // ── MutationObserver: catch new <video>/<audio> elements ────────────────
  const _svbObserver = new MutationObserver((mutations) => {
    let hasMedia = false;
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof HTMLMediaElement) { hasMedia = true; break; }
        if (node instanceof Element && node.querySelector?.("video, audio")) { hasMedia = true; break; }
      }
      if (hasMedia) break;
    }
    if (hasMedia) {
      debugLog("spa", "new media element detected via MutationObserver", {});
      void applyToAllMedia({ allowConnect: true, reason: "mutation:new-media" });
    }
  });
  _svbObserver.observe(document.documentElement, { childList: true, subtree: true });
})();
