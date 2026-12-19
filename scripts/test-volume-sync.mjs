"use strict";

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hookSource = fs.readFileSync(path.join(root, "page-hook.js"), "utf8");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function near(actual, expected, epsilon = 1e-6) {
  return Math.abs(actual - expected) <= epsilon;
}

class AudioNode {
  constructor() {
    this.connections = [];
  }

  connect(destination) {
    this.connections.push(destination);
    return destination;
  }

  disconnect() {
    this.connections.length = 0;
  }
}

class AudioDestinationNode extends AudioNode {}

class GainNode extends AudioNode {
  constructor() {
    super();
    this.gain = { value: 1 };
  }
}

class CompressorNode extends AudioNode {
  constructor() {
    super();
    this.threshold = { value: 0 };
    this.knee = { value: 0 };
    this.ratio = { value: 0 };
    this.attack = { value: 0 };
    this.release = { value: 0 };
  }
}

class MediaElementSourceNode extends AudioNode {}

class AudioContext {
  constructor() {
    this.state = "running";
    this.destination = new AudioDestinationNode();
  }

  createMediaElementSource() {
    return new MediaElementSourceNode();
  }

  createGain() {
    return new GainNode();
  }

  createDynamicsCompressor() {
    return new CompressorNode();
  }

  resume() {
    this.state = "running";
    return Promise.resolve();
  }

  close() {
    this.state = "closed";
    return Promise.resolve();
  }
}

class HTMLMediaElement {
  constructor() {
    this._volume = 1;
    this._muted = false;
    this.paused = true;
    this.readyState = 4;
    this.isConnected = true;
  }

  play() {
    this.paused = false;
    return Promise.resolve();
  }
}

Object.defineProperty(HTMLMediaElement.prototype, "volume", {
  configurable: true,
  get() {
    return this._volume;
  },
  set(value) {
    this._volume = Number(value);
  }
});

Object.defineProperty(HTMLMediaElement.prototype, "muted", {
  configurable: true,
  get() {
    return this._muted;
  },
  set(value) {
    this._muted = Boolean(value);
  }
});

HTMLMediaElement.HAVE_NOTHING = 0;
HTMLMediaElement.HAVE_METADATA = 1;
HTMLMediaElement.HAVE_CURRENT_DATA = 2;

function loadHook() {
  const listeners = new Map();
  const fakeDocument = {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    dispatch(type) {
      for (const listener of listeners.get(type) ?? []) {
        listener({ type, isTrusted: true });
      }
    }
  };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    Number,
    Object,
    Boolean,
    String,
    JSON,
    Error,
    WeakMap,
    Set,
    Map,
    URL,
    AudioNode,
    AudioDestinationNode,
    AudioContext,
    HTMLMediaElement,
    document: fakeDocument,
    location: {
      hostname: "example.com",
      origin: "https://example.com",
      href: "https://example.com/watch"
    },
    navigator: {},
    addEventListener() {}
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(hookSource, sandbox, { filename: "page-hook.js" });
  return { hook: sandbox.__SVBHook, document: fakeDocument };
}

const { hook, document } = loadHook();
hook.applySettings({ volume: 200, useLimiter: false });

const firstContext = new AudioContext();
const firstElement = new HTMLMediaElement();
firstElement.volume = 0.25;
firstContext.createMediaElementSource(firstElement);

let gains = hook.getDebugState().mesGains.map((entry) => entry.gain);
// Firefox's MediaElementAudioSourceNode already carries the player's level.
const output = (element, gain) => (element.muted ? 0 : element.volume) * gain;
assert(near(output(firstElement, gains[0]), 0.5), `25% at 200% must give 50%, got gain ${gains[0]}`);

const secondContext = new AudioContext();
const secondElement = new HTMLMediaElement();
secondElement.volume = 1;
secondContext.createMediaElementSource(secondElement);

hook.applySettings({ volume: 200, useLimiter: false });
gains = hook.getDebugState().mesGains.map((entry) => entry.gain);
assert(near(output(firstElement, gains[0]), 0.5), "second media element must not reset first output");
assert(near(output(secondElement, gains[1]), 2), "second element must use its own volume");

firstElement.volume = 0.5;
gains = hook.getDebugState().mesGains.map((entry) => entry.gain);
assert(near(output(firstElement, gains[0]), 1), "50% at 200% must give 100%");
assert(near(gains[1], 2), `first volume change must not alter second gain, got ${gains[1]}`);

firstElement.volume = 0.4;
firstElement.volume = 1;
assert(firstElement.volume === 0.4, `programmatic reset must be blocked, got ${firstElement.volume}`);
gains = hook.getDebugState().mesGains.map((entry) => entry.gain);
assert(near(output(firstElement, gains[0]), 0.8), "blocked reset must keep the original output");

hook.applySettings({ volume: 100, useLimiter: false });
gains = hook.getDebugState().mesGains.map((entry) => entry.gain);
assert(near(gains[0], 1) && near(gains[1], 1), "neutral boost must be transparent to both players");
hook.applySettings({ volume: 200, useLimiter: false });

document.dispatch("pointerdown");
firstElement.volume = 1;
assert(firstElement.volume === 1, `trusted input must raise volume, got ${firstElement.volume}`);
gains = hook.getDebugState().mesGains.map((entry) => entry.gain);
assert(near(output(firstElement, gains[0]), 2), "trusted input must raise output");
document.dispatch("pointerup");

// createMediaElementSource() outputs silence for cross-origin media that is not
// CORS-enabled and reroutes the element's own audio into that graph, so such
// elements must never be claimed (Instagram, Twitch clips, most CDN players).
function playableElement(currentSrc, crossOrigin) {
  const element = new HTMLMediaElement();
  element.currentSrc = currentSrc;
  element.crossOrigin = crossOrigin ?? "";
  element.paused = false;
  element.readyState = HTMLMediaElement.HAVE_CURRENT_DATA;
  return element;
}

const crossOrigin = playableElement("https://scontent-fra3-1.cdninstagram.com/v/t50.2886-16/clip.mp4");
const crossOriginResult = hook.tryProactiveBoost(crossOrigin);
assert(
  crossOriginResult.ok === false && crossOriginResult.reason === "skip-cross-origin-mes",
  `cross-origin media without CORS must not be claimed, got ${JSON.stringify(crossOriginResult)}`
);

const corsMedia = playableElement("https://cdn.example.net/clip.mp4", "anonymous");
assert(
  hook.tryProactiveBoost(corsMedia).reason !== "skip-cross-origin-mes",
  "CORS-enabled media must stay boostable"
);

const blobMedia = playableElement("blob:https://example.com/8f3c1d");
assert(
  hook.tryProactiveBoost(blobMedia).reason !== "skip-cross-origin-mes",
  "blob: MediaSource media must stay boostable"
);

const sameOrigin = playableElement("https://example.com/media/clip.mp4");
assert(
  hook.tryProactiveBoost(sameOrigin).reason !== "skip-cross-origin-mes",
  "same-origin media must stay boostable"
);

const beforeClose = hook.getDebugState().mesGains.length;
await firstContext.close();
hook.applySettings({ volume: 175, useLimiter: true });
const afterClose = hook.getDebugState();
assert(afterClose.mesGains.length === beforeClose - 1, "closed context must no longer retain a tracked gain");
assert(afterClose.mesGains.some(entry => near(entry.gain, 1.75)), "other media remains boostable");
assert(secondContext.state === "running", "unrelated contexts must not be closed");
console.log("ok per-element volume sync and closed-context cleanup");
