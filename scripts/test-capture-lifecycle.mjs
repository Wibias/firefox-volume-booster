import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = readFileSync(new URL("../capture/capture.js", import.meta.url), "utf8");

function environment() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { textContent: "", disabled: false, srcObject: null, addEventListener() {} });
    return elements.get(id);
  };
  const calls = { captures: 0, stopped: 0, messages: [] };
  const track = { stop() { calls.stopped++; } };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  let timer;
  const ctx = vm.createContext({
    document: { getElementById: element, addEventListener() {} },
    navigator: { userActivation: { isActive: true }, mediaDevices: {
      getSupportedConstraints: () => ({}),
      getDisplayMedia: async () => { calls.captures++; return stream; }
    }},
    AudioContext: class { constructor() { throw new Error("graph setup failed"); } },
    browser: { storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
      runtime: { sendMessage: async message => { calls.messages.push(message); }, onMessage: { addListener() {} } } },
    debugLog() {},
    setInterval(fn) { timer = fn; return 1; },
    clearInterval() {},
    console
  });
  vm.runInContext(source, ctx);
  return { ctx, calls, element, stream, run: expr => vm.runInContext(expr, ctx), timer: () => timer };
}

test("capture opens only after explicit start and cleans up setup failure", async () => {
  const e = environment();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(e.calls.captures, 0, "opening capture page must not prompt automatically");
  await e.run("Promise.all([startShare(), startShare()])");
  assert.equal(e.calls.captures, 1, "concurrent start must not open another picker");
  assert.equal(e.calls.stopped, 1);
  assert.equal(e.run("stream"), null);
  assert.equal(e.element("preview").srcObject, null);
  assert.equal(e.element("start").disabled, false);
  assert.ok(e.calls.messages.some(m => m.action === "tabShareFailed"));
});

test("closed audio context ends capture without another permission prompt", async () => {
  const e = environment();
  await new Promise(resolve => setImmediate(resolve));
  e.ctx.fakeStream = e.stream;
  e.run('stream = fakeStream; context = {state: "closed", close: async () => {}}; startKeepAlive();');
  e.timer()();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(e.calls.captures, 0);
  assert.equal(e.calls.stopped, 1);
  assert.equal(e.run("stream"), null);
  assert.ok(e.calls.messages.some(m => m.action === "tabShareStopped"));
});
