import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

function environment() {
  let reads = 0;
  let storageListener;
  const messages = [];
  const event = { addListener() {} };
  const ctx = vm.createContext({
    browser: {
      storage: {
        local: { get: async () => {
          reads++;
          return { globalVolume: 120, maxVolume: 500, domains: {
            "www.example.test": { volume: 240, useGlobal: false },
            "global.test": { volume: 400, useGlobal: true },
          }};
        }},
        onChanged: { addListener(fn) { storageListener = fn; } },
      },
      runtime: { onMessage: event },
      tabs: {
        query: async () => Array.from({length: 30}, (_, i) => ({
          id: i + 1, url: i % 2 ? "https://global.test/" : "https://example.test/",
        })),
        onRemoved: event,
      },
    },
    URL,
    broadcastTabMessage: async (id, message) => { messages.push({id,message}); },
  });
  vm.runInContext(read("lib/domain.js"), ctx);
  vm.runInContext(read("background.js"), ctx);
  return { ctx, reads: () => reads, messages, notify: storageListener };
}

test("single request uses one read and preserves domain semantics", async () => {
  const e = environment();
  const settings = await vm.runInContext('getSettings("example.test", 1)', e.ctx);
  assert.equal(e.reads(), 1);
  assert.equal(settings.volume, 240);
  assert.equal(settings.volumeScope, "domain");
});

test("one storage update uses one snapshot for all 30 tabs", async () => {
  const e = environment();
  e.notify({globalVolume: {newValue: 120}}, "local");
  for (let i=0; i<20 && e.messages.length<30; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(e.messages.length, 30);
  assert.equal(e.reads(), 1);
  for (const {id,message} of e.messages) {
    assert.equal(message.settings.volume, id % 2 ? 240 : 120);
    assert.equal(message.settings.volumeScope, id % 2 ? "domain" : "global");
  }
});
