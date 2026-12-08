"use strict";

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function mockNode(name) {
  return {
    name,
    connections: [],
    connect(dest) {
      this.connections.push(dest.name);
      return dest;
    },
    disconnect() {
      this.connections.length = 0;
    }
  };
}

function wireGraph({ source, gainNode, limiter, context, useLimiter, currentGain }) {
  if (!source || !gainNode || !context || context.state === "closed") return "skip";
  source.disconnect();
  gainNode.disconnect();
  if (limiter) limiter.disconnect();
  source.connect(gainNode);
  if (useLimiter && currentGain > 1.01) {
    gainNode.connect(limiter);
    limiter.connect(context.destination);
    return "limited";
  }
  gainNode.connect(context.destination);
  return "direct";
}

const destination = mockNode("destination");
const source = mockNode("source");
const gainNode = mockNode("gain");
const limiter = mockNode("limiter");
const context = { state: "running", destination };

const first = wireGraph({
  source,
  gainNode,
  limiter,
  context,
  useLimiter: false,
  currentGain: 5
});
assert(first === "direct", `limiter-off first wire must connect, got ${first}`);
assert(source.connections.join(",") === "gain", `source->gain, got ${source.connections}`);
assert(gainNode.connections.join(",") === "destination", `gain->destination, got ${gainNode.connections}`);

const limited = wireGraph({
  source,
  gainNode,
  limiter,
  context,
  useLimiter: true,
  currentGain: 5
});
assert(limited === "limited", `limiter-on must wire compressor, got ${limited}`);
assert(gainNode.connections.join(",") === "limiter", `gain->limiter, got ${gainNode.connections}`);
assert(limiter.connections.join(",") === "destination", `limiter->destination, got ${limiter.connections}`);

const background = fs.readFileSync(path.join(root, "background.js"), "utf8");
assert(!/browser\.runtime\.onInstalled\.addListener[\s\S]*?browser\.tabs\.reload/.test(background), "install/update must not reload user tabs");
const started = background.split("case \"tabShareStarted\":")[1]?.split("case \"")[0] ?? "";
assert(started.includes("unmuteShareTarget"), "tabShareStarted must unmute the source tab");
assert(!/tabs\.update\([^)]*muted:\s*true/.test(started), "tabShareStarted must not mute the source tab");

const capture = fs.readFileSync(path.join(root, "capture/capture.js"), "utf8");
assert(capture.includes("suppressLocalAudioPlayback"), "capture should request suppressLocalAudioPlayback when supported");
assert(capture.includes("startKeepAlive"), "capture must keep AudioContext alive");
assert(!capture.includes("if (w === lastLimiterState) return"), "limiter-state early return silences first connect");

const jsFiles = [
  "background.js",
  "content.js",
  "page-boost.js",
  "page-hook.js",
  "capture/capture.js",
  "popup/popup.js",
  "lib/tab-capture.js",
  "lib/domain.js",
  "lib/debug.js"
];
for (const rel of jsFiles) {
  const result = spawnSync(process.execPath, ["--check", path.join(root, rel)], { encoding: "utf8" });
  assert(result.status === 0, `${rel} syntax failed: ${result.stderr}`);
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
assert(!manifest.permissions.includes("tabCapture"), "unsupported Firefox permission tabCapture");
assert(manifest.content_scripts?.some((s) => s.js?.includes("page-hook.js")), "page-hook.js missing from manifest");
assert(manifest.action?.default_icon?.["48"], "action.default_icon missing");

const pageBoost = fs.readFileSync(path.join(root, "page-boost.js"), "utf8");
const content = fs.readFileSync(path.join(root, "content.js"), "utf8");
const contentVersion = /const EXT_VERSION = "([^"]+)"/.exec(content)?.[1];
const pageBoostVersion = /extensionVersion: "([^"]+)"/.exec(pageBoost)?.[1];
assert(contentVersion === manifest.version, `content version ${contentVersion} != manifest ${manifest.version}`);
assert(pageBoostVersion === manifest.version, `page-boost version ${pageBoostVersion} != manifest ${manifest.version}`);
assert(pageBoost.includes("applyDrmCaptureStream"), "DRM captureStream tap missing");
assert(pageBoost.includes("mozCaptureStream"), "mozCaptureStream fallback missing");
assert(!/if \(isDrmHost\(\)\) return false;\s*return true;/.test(pageBoost), "MES must not skip DRM hosts");

console.log("ok capture-graph + mute-policy + syntax");
