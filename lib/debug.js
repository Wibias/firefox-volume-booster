"use strict";

/** @type {boolean} */
let debugEnabled = false;

/** @type {Map<string, { signature: string, at: number, suppressed: number }>} */
const logState = new Map();

async function loadDebugSetting() {
  try {
    const data = await browser.storage.local.get(["debugEnabled"]);
    debugEnabled = Boolean(data.debugEnabled);
  } catch {
    debugEnabled = false;
  }
  return debugEnabled;
}

function isDebugEnabled() {
  return debugEnabled;
}

function setDebugEnabled(value) {
  debugEnabled = Boolean(value);
}

function stableStringify(value) {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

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

function debugLog(scope, message, data, options = {}) {
  if (!debugEnabled) return;

  const key = `${scope}|${message}`;
  const signature = options.signature ?? stableStringify(data);
  const decision = shouldEmitDebugLog(key, signature, options);
  if (!decision.emit) return;

  const prefix = `[Safe Volume Booster/${scope}]`;
  let suffix = "";

  if (decision.heartbeat) {
    suffix = " (heartbeat, unchanged)";
  } else if (decision.suppressed > 0) {
    suffix = ` (+${decision.suppressed} identical suppressed)`;
  }

  if (data !== undefined) {
    console.log(prefix, `${message}${suffix}`, data);
  } else {
    console.log(prefix, `${message}${suffix}`);
  }
}

if (typeof browser !== "undefined" && browser.storage?.onChanged) {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.debugEnabled) return;
    debugEnabled = Boolean(changes.debugEnabled.newValue);
    if (debugEnabled) {
      console.info("[Safe Volume Booster] Debug-Logging aktiviert.");
    }
  });
}

void loadDebugSetting();
