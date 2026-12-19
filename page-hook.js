"use strict";

/**
 * Page-world audio boost (MAIN world, document_start).
 *
 * - Patches createMediaElementSource when players use Web Audio.
 * - Proactively claims native <video>/<audio> when players don't (xvideos, etc.).
 */
(() => {
  if (window.__SVBHook && window.__SVBHook.version === "1.9.3") return;

  // Keep the lookup weak; native/page-owned audio graphs remain authoritative.
  // Never close a context simply because its element was temporarily detached.
  class WeakIterableSet {
    constructor() {
      this.refs = new Set();
      this.index = new WeakMap();
      this.finalizer = new FinalizationRegistry(ref => this.refs.delete(ref));
    }
    add(value) {
      if (this.index.has(value)) return;
      const ref = new WeakRef(value);
      this.index.set(value, ref);
      this.refs.add(ref);
      this.finalizer.register(value, ref, ref);
    }
    delete(value) {
      const ref = this.index.get(value);
      if (!ref) return;
      this.index.delete(value);
      this.refs.delete(ref);
      this.finalizer.unregister(ref);
    }
    *[Symbol.iterator]() {
      for (const ref of this.refs) {
        const value = ref.deref();
        if (value) yield value; else this.refs.delete(ref);
      }
    }
    get size() { return Array.from(this).length; }
  }
  const chains = new WeakIterableSet();
  const liveGains = new WeakIterableSet();
  const elementRoutes = new WeakMap();
  const proactiveContexts = new WeakMap();
  const fallbackRoutes = new WeakSet();
  const pendingResumes = new WeakMap();
  const proactiveEntries = new WeakIterableSet();
  const gainContexts = new WeakMap();
  const gainElements = new WeakMap();
  const sourceContexts = new WeakSet();
  const elementPlayerVol = new WeakMap();
  const trustedInput = { pointerDown: false, lastAt: 0 };
  let internalConnect = false;
  let sourceRouteCount = 0;

const state = (window.__SVBHook = {
  version: "1.9.3",
  boostGain: 1,
  useLimiter: false,
  interceptCount: 0,
  sourceGainCount: 0,
  chains,
  lastProactive: null
});

  const origConnect = AudioNode.prototype.connect;
  const origDisconnect = AudioNode.prototype.disconnect;
  const origCreateMediaElementSource = AudioContext.prototype.createMediaElementSource;
  const origPlay = HTMLMediaElement.prototype.play;
  const _origMutedDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted");

  // A suspended context cannot silence a player it has not claimed. Only
  // release mutes we set ourselves, even if the player leaves the DOM.
  const temporaryMutes = new WeakIterableSet();
  state.muteUntilReset = element => {
    if (element.muted) return;
    temporaryMutes.add(element);
    _origMutedDescriptor.set.call(element, true);
  };
  state.releaseTemporaryMutes = () => {
    for (const element of temporaryMutes) {
      temporaryMutes.delete(element);
      if (element.muted) _origMutedDescriptor.set.call(element, false);
    }
  };

  function isYouTubeHost() {
    return /(^|\.)youtube\.com$/i.test(location.hostname);
  }

  function isTwitchHost() {
    return /(^|\.)twitch\.tv$/i.test(location.hostname);
  }

  function isDrmHost() {
    return /(^|\.)(netflix\.com|disneyplus\.com|primevideo\.com|amazon\.com|hulu\.com|max\.com|hbomax\.com|paramountplus\.com|peacocktv\.com|apple\.com)$/i.test(location.hostname);
  }

  function isProtectedMedia(element) {
    if (!element) return false;
    if (element.mediaKeys) return true;
    if (element.webkitKeys) return true;
    return isDrmHost();
  }

  // createMediaElementSource() outputs silence for media that is not
  // CORS-same-origin, and it also reroutes the element's own output into that
  // silent graph — so claiming such an element mutes the page instead of
  // boosting it.  Instagram, Twitch clips and most CDN players stream
  // progressive media without CORS headers.  Media fed through a page-created
  // blob: MediaSource is same-origin and stays boostable.
  function isCrossOriginMediaWithoutCors(element) {
    const source = element?.currentSrc || element?.src || "";
    if (!source) return true;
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

  if (isYouTubeHost() && window !== window.top) {
    return;
  }

  if (location.hostname === "supervisor.ext-twitch.tv") {
    return;
  }

  function connectInternal(source, destination, output, input) {
    internalConnect = true;
    try {
      return origConnect.call(source, destination, output, input);
    } finally {
      internalConnect = false;
    }
  }

  function disconnectInternal(node, destination, output, input) {
    internalConnect = true;
    try {
      if (destination === undefined) {
        return origDisconnect.call(node);
      }
      return origDisconnect.call(node, destination, output, input);
    } finally {
      internalConnect = false;
    }
  }

  function clampVolume(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 1;
    return Math.max(0, Math.min(1, parsed));
  }

  function noteTrustedInput(event) {
    if (!event.isTrusted) return;
    if (event.type === "pointerdown") trustedInput.pointerDown = true;
    else if (event.type === "pointerup" || event.type === "pointercancel") trustedInput.pointerDown = false;
    trustedInput.lastAt = Date.now();
  }

  for (const type of ["pointerdown", "pointerup", "pointercancel", "keydown", "keyup", "input", "wheel"]) {
    document.addEventListener(type, noteTrustedInput, { capture: true, passive: true });
  }

  window.addEventListener("blur", () => { trustedInput.pointerDown = false; }, { capture: true });

  state.hasRecentTrustedInput = () =>
    trustedInput.pointerDown || Date.now() - trustedInput.lastAt < 250;

  function syncGainValue(gainNode) {
    // Firefox already applies the player's volume at the media source.
    // The extension's gain must be unity at 100%, including on mixed audio.
    gainNode.gain.value = Math.max(0, state.boostGain);
  }

  function shouldLimit() {
    return state.useLimiter && state.boostGain > 1.01;
  }

  function wireChain(chain) {
    const routeKey = shouldLimit() ? "limited" : "direct";
    if (chain.wiredRoute === routeKey && chain.destConnected) return routeKey;

    try {
      chain.gainNode.disconnect();
    } catch {}
    try {
      chain.limiter.disconnect();
    } catch {}

    if (shouldLimit()) {
      chain.limiter.threshold.value = 0;
      chain.limiter.knee.value = 0;
      chain.limiter.ratio.value = 20;
      chain.limiter.attack.value = 0.001;
      chain.limiter.release.value = 0.01;
      connectInternal(chain.gainNode, chain.limiter);
      connectInternal(chain.limiter, chain.context.destination);
    } else {
      connectInternal(chain.gainNode, chain.context.destination);
    }

    chain.wiredRoute = routeKey;
    chain.destConnected = true;
    return routeKey;
  }

  function getChain(context) {
    let chain = state.contexts?.get(context);
    if (!chain) {
      if (!state.contexts) state.contexts = new WeakMap();
      chain = {
        context,
        gainNode: context.createGain(),
        limiter: context.createDynamicsCompressor(),
        wiredRoute: null,
        destConnected: false
      };
      syncGainValue(chain.gainNode);
      state.contexts.set(context, chain);
      chains.add(chain);
    }
    return chain;
  }

  function isOwnChainNode(node, chain) {
    return node === chain.gainNode || node === chain.limiter;
  }

 function delegateSourceToGain(source, gainNode) {
   liveGains.add(gainNode);
   sourceRouteCount += 1;
   state.sourceGainCount = sourceRouteCount;

    connectInternal(source, gainNode);

    source.connect = function connectDelegated(destination, output, input) {
      if (destination === gainNode) {
        return source;
      }
      syncGainValue(gainNode);
      return connectInternal(gainNode, destination, output, input);
    };

    source.disconnect = function disconnectDelegated(destination, output, input) {
      if (destination === gainNode) {
        return;
      }
      if (destination === undefined) {
        return disconnectInternal(gainNode);
      }
      return disconnectInternal(gainNode, destination, output, input);
    };
  }

  function resumeContext(context, waitingElement = null) {
    if (context?.state !== "suspended" || pendingResumes.has(context)) return;
    const target = waitingElement ? new WeakRef(waitingElement) : null;
    const pending = Promise.resolve(context.resume());
    pendingResumes.set(context, pending);
    void pending.then(() => {
      // A user gesture can release autoplay long after the last media event.
      // Recheck the element and the current settings before claiming it.
      const element = target?.deref();
      const entry = element && proactiveContexts.get(element);
      if (entry?.context === context && !entry.source && context.state === "running") {
        proactiveBoostElement(element);
      }
    }).catch(() => {}).finally(() => pendingResumes.delete(context));
  }

  function pruneClosedGraphs() {
    for (const chain of chains) if (chain.context.state === "closed") chains.delete(chain);
    for (const gain of liveGains) if (gainContexts.get(gain)?.state === "closed") {
      liveGains.delete(gain);
      sourceRouteCount = Math.max(0, sourceRouteCount - 1);
    }
    for (const entry of proactiveEntries) if (entry.context.state === "closed") proactiveEntries.delete(entry);
    sourceRouteCount = liveGains.size;
    state.sourceGainCount = sourceRouteCount;
  }
  function isProactiveLive() {
    pruneClosedGraphs();
    for (const entry of proactiveEntries) {
      if (entry?.context?.state === "running" && entry.gainNode && gainElements.get(entry.gainNode)?.isConnected) {
        return true;
      }
    }
    return false;
  }

  function hasWiredDestinationChain() {
    pruneClosedGraphs();
    for (const chain of chains) {
      if (chain.destConnected && chain.context.state === "running") return true;
    }
    return false;
  }

  function proactiveBoostElement(element) {
    if (!(element instanceof HTMLMediaElement) || !element.isConnected) {
      return { ok: false, reason: "not-media" };
    }

    if (fallbackRoutes.has(element)) return { ok: false, reason: "already-fallback-routed" };

   // DRM-protected elements must NOT be claimed via createMediaElementSource — it breaks Widevine/EME.
   if (isProtectedMedia(element)) {
     return { ok: false, reason: "skip-drm" };
   }

   // Claiming cross-origin media replaces working audio with a silent graph.
   // Those elements stay untouched so the page keeps playing normally.
   if (isCrossOriginMediaWithoutCors(element)) {
     return { ok: false, reason: "skip-cross-origin-mes" };
   }

   // Twitch never routes through AudioDestinationNode (interceptCount stays 0).
   // Proactive MES claims the <video>, blocks the working page-boost MES fallback,
   // and often stays silent (AudioContext created before a user gesture / too early).
   if (isTwitchHost()) {
     return { ok: false, reason: "skip-twitch-use-mes" };
   }

   // For gain <= 1.01, set element.volume directly instead of creating a Web Audio graph.
   if (state.boostGain <= 1.01) {
     return { ok: true, reason: "volume-direct" };
   }

    const existingRoute = elementRoutes.get(element);
    if (existingRoute) {
      syncGainValue(existingRoute.gainNode);
      resumeContext(existingRoute.context);
      return { ok: true, reason: "already-routed", contextState: existingRoute.context?.state };
    }

    const existingProactive = proactiveContexts.get(element);
    if (existingProactive?.source) {
      if (existingProactive.gainNode) syncGainValue(existingProactive.gainNode);
      resumeContext(existingProactive.context);
      return {
        ok: existingProactive.context?.state === "running",
        reason: "already-proactive",
        contextState: existingProactive.context?.state
      };
    }

    // Claiming before the element has media data often yields a permanently silent graph.
    if (element.paused || element.muted || element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      return { ok: false, reason: "not-ready", readyState: element.readyState };
    }

    try {
      const context = existingProactive?.context ?? new AudioContext();
      if (!existingProactive) proactiveContexts.set(element, { context, source: null, gainNode: null });
      resumeContext(context, element);
      if (context.state !== "running") return { ok: false, reason: "waiting-for-context" };
      const source = context.createMediaElementSource(element);
      source.connect(context.destination);
      resumeContext(context);

      const route = elementRoutes.get(element);
      const entry = { context, source, gainNode: route?.gainNode ?? null };
      proactiveContexts.set(element, entry);
      proactiveEntries.add(entry);

      state.lastProactive = {
        ok: context.state === "running",
        reason: context.state === "running" ? "proactive-connected" : "proactive-suspended",
        sourceGainCount: sourceRouteCount,
        contextState: context.state
      };
      return state.lastProactive;
    } catch (error) {
      const pending = proactiveContexts.get(element);
      if (pending && !elementRoutes.has(element)) {
        proactiveContexts.delete(element);
        void pending.context.close().catch(() => {});
      }
      state.lastProactive = {
        ok: false,
        reason: "proactive-failed",
        error: String(error?.message || error)
      };
      return state.lastProactive;
    }
  }

  function scanProactiveBoost() {
    const results = [];
    for (const element of document.querySelectorAll("video, audio")) {
      if (element.paused && element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        continue;
      }
      const result = proactiveBoostElement(element);
      if (result.ok) {
        results.push({ label: element.currentSrc?.slice(-40) || element.tagName, ...result });
      }
    }
    return results;
  }

const _origVolumeDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
const _hookUserMuted = new WeakMap();
 const _hookMuteArmedAt = new WeakMap();
const _hookLastChange = new WeakMap();

  // Intercept volume setter: keep a user-selected level below 100% from being
  // overwritten by a programmatic reset. Each element keeps its own value.
  Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
    set(v) {
      const clamped = clampVolume(v);
      const prev = elementPlayerVol.get(this);
      const userActive = state.hasRecentTrustedInput();

      // Sites often restore their own 100% volume after the user picked a lower
      // level. Keep the user's level unless the write happens during real input.
      if (prev !== undefined && clamped === 1.0 && prev !== 1.0 && !userActive) { return; }
      elementPlayerVol.set(this, clamped);
      _origVolumeDescriptor.set.call(this, clamped);
    },
    get() { return _origVolumeDescriptor.get.call(this); }
  });

 // Intercept muted setter: block site auto-unmute only after user muted from sound-on.
 // Initial autoplay muted=true (Instagram Stories, etc.) must not arm this block.
 Object.defineProperty(HTMLMediaElement.prototype, 'muted', {
   set(v) {
     const nowMuted = Boolean(v);
     if (nowMuted) temporaryMutes.delete(this);
     const hadEntry = _hookUserMuted.has(this);
     const prev = _hookUserMuted.get(this);
     const now = Date.now();

     if (prev === false && nowMuted === true) {
       _hookMuteArmedAt.set(this, now);
     } else if (!hadEntry && nowMuted === true) {
       _hookMuteArmedAt.delete(this);
     }

     if (prev === true && nowMuted === false) {
       const armedAt = _hookMuteArmedAt.get(this);
       if (armedAt !== undefined && now - armedAt < 300) {
         return;
       }
     }

     _hookUserMuted.set(this, nowMuted);
     _hookLastChange.set(this, now);
     _origMutedDescriptor.set.call(this, nowMuted);
   },
   get() { return _origMutedDescriptor.get.call(this); }
 });

  AudioContext.prototype.createMediaElementSource = function createMediaElementSource(element) {
    if (isProtectedMedia(element)) {
      return origCreateMediaElementSource.call(this, element);
    }

    const cached = elementRoutes.get(element);
    if (cached) {
      syncGainValue(cached.gainNode);
      return cached.source;
    }

    let source;
    try {
      source = origCreateMediaElementSource.call(this, element);
    } catch (error) {
      if (cached) {
        syncGainValue(cached.gainNode);
        return cached.source;
      }
      throw error;
    }

    elementPlayerVol.set(element, clampVolume(element.volume));
    // Players can connect their mixer to the output before creating sources.
    // Keep that context on its existing output path to avoid a second boost.
    const chain = state.contexts?.get(this);
    if (chain) {
      elementRoutes.set(element, { source, gainNode: chain.gainNode, context: this });
      return source;
    }

    const gainNode = this.createGain();
    gainElements.set(gainNode, element);
    gainContexts.set(gainNode, this);
    syncGainValue(gainNode);
    delegateSourceToGain(source, gainNode);
    sourceContexts.add(this);
    elementRoutes.set(element, { source, gainNode, context: this });
    return source;
  };

  AudioNode.prototype.connect = function connectPatched(destination, output, input) {
    if (internalConnect) {
      return origConnect.call(this, destination, output, input);
    }

    if (isDrmHost()) {
      return origConnect.call(this, destination, output, input);
    }

    if (destination instanceof AudioDestinationNode) {
      pruneClosedGraphs();
      if (sourceContexts.has(destination.context)) {
        return origConnect.call(this, destination, output, input);
      }

      const chain = getChain(destination.context);
      if (isOwnChainNode(this, chain)) {
        return origConnect.call(this, destination, output, input);
      }

      syncGainValue(chain.gainNode);
      const routeKey = wireChain(chain);
      state.interceptCount += 1;
      state.lastRouteKey = routeKey;
      state.lastBoostGain = state.boostGain;
      return origConnect.call(this, chain.gainNode, output, input);
    }

    return origConnect.call(this, destination, output, input);
  };

  HTMLMediaElement.prototype.play = function playWithProactiveBoost(...args) {
    proactiveBoostElement(this);
    return origPlay.apply(this, args);
  };

  document.addEventListener(
    "loadedmetadata",
    (event) => {
      if (event.target instanceof HTMLMediaElement) {
        proactiveBoostElement(event.target);
      }
    },
    true
  );

  document.addEventListener(
    "playing",
    (event) => {
      if (event.target instanceof HTMLMediaElement) {
        proactiveBoostElement(event.target);
      }
    },
   true
 );

 // sourceGainCount alone is NOT an active path — createMediaElementSource may
 // have claimed the element while the AudioContext is still suspended / unwired.
 state.hasActiveBoostPath = function hasActiveBoostPath() {
   return hasWiredDestinationChain() || isProactiveLive();
 };

 state.hasLiveProactive = isProactiveLive;
  state.hasElementRoute = element => elementRoutes.has(element) || proactiveContexts.has(element);
  state.registerFallbackRoute = element => fallbackRoutes.add(element);

  document.addEventListener("volumechange", event => {
    if (event.target instanceof HTMLMediaElement && !event.target.muted) proactiveBoostElement(event.target);
  }, true);

  state.tryProactiveBoost = function tryProactiveBoost(element) {
    if (element) {
      return proactiveBoostElement(element);
    }
    return scanProactiveBoost();
  };

  state.applySettings = function applySettings(next) {
    const volume = Number(next?.volume ?? 100);
    state.boostGain = volume / 100;
    state.useLimiter = next?.useLimiter === true;
    pruneClosedGraphs();


    for (const gainNode of liveGains) {
      syncGainValue(gainNode);
    }

    for (const chain of chains) {
      syncGainValue(chain.gainNode);
      wireChain(chain);
    }

    let proactiveRunning = 0;
    let proactiveSuspended = 0;
    for (const entry of proactiveEntries) {
      resumeContext(entry.context);
      if (entry.context?.state === "running") proactiveRunning += 1;
      else if (entry.context?.state === "suspended") proactiveSuspended += 1;
    }

    return {
      boostGain: state.boostGain,
      interceptCount: state.interceptCount,
      sourceGainCount: sourceRouteCount,
      chainCount: chains.size,
      useLimiter: state.useLimiter,
      lastProactive: state.lastProactive,
      proactiveRunning,
      proactiveSuspended,
      activeBoostPath: state.hasActiveBoostPath()
    };
  };

  state.getDebugState = function getDebugState() {
    pruneClosedGraphs();
    const chainStates = [];
    for (const chain of chains) {
      chainStates.push({
        boostGain: chain.gainNode.gain.value,
        wiredRoute: chain.wiredRoute,
        destConnected: chain.destConnected,
        contextState: chain.context.state
      });
    }

    const mesGains = [];
    for (const gainNode of liveGains) {
      mesGains.push({ gain: gainNode.gain.value });
    }

    return {
      boostGain: state.boostGain,
      interceptCount: state.interceptCount,
      sourceGainCount: sourceRouteCount,
      chainCount: chains.size,
      mesGains,
      chains: chainStates,
      useLimiter: state.useLimiter,
      lastProactive: state.lastProactive
    };
  };

 state.dump = function dump() {
   const gainValues = [];
   for (const g of liveGains) { gainValues.push(g.gain?.value ?? 'null'); }
   const elemCount = document.querySelectorAll('video, audio').length;
   for (const el of document.querySelectorAll('video, audio')) {
     const route = elementRoutes.get(el);

   }
   return state.getDebugState();
 };
  // Expose original Web Audio methods so the MES fallback (page-boost.js)
  // can use them without triggering our monkey-patch counters.
 state.origConnect = origConnect;
 state.origCreateMediaElementSource = origCreateMediaElementSource;
  state.origDisconnect = origDisconnect;
})();
