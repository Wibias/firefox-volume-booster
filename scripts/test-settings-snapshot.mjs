import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

function environment(extra = {}, tabOverride = null) {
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
          }, ...extra};
        }},
        ...(tabOverride ? { session: { get: async key => key === "temporaryVolume:1" ? { [key]: tabOverride } : {} } } : {}),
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

test("session-only volume applies only to its tab and host", async () => {
  const e = environment({}, {hostname:"example.test",volume:175});
  const settings = (host,id) => vm.runInContext(`getSettings(${JSON.stringify(host)}, ${id})`, e.ctx);
  assert.equal((await settings("example.test",1)).volume,175);
  assert.equal((await settings("example.test",2)).volume,240);
  assert.equal((await settings("global.test",1)).volume,120);
});

test("global pause and explicit site opt-out override even a tab setting", async () => {
  for (const extra of [{boostPaused:true},{excludedDomains:["example.test"]}]) {
    const e = environment({...extra,useLimiter:true,tabCapture:{enabled:true}}, {hostname:"example.test",volume:175});
    const result = await vm.runInContext('getSettings("example.test",1)', e.ctx);
    assert.equal(result.volume,100);
    assert.equal(result.useLimiter,false);
    assert.equal(result.tabCapture.enabled,false);
    assert.equal(result.temporaryVolume,175);
  }
});

test("maximum changes reach all tabs with a single batched session read", async () => {
  const e = environment({ maxVolume: 160 }, { hostname: "example.test", volume: 145 });
  const reads = [];
  e.ctx.browser.storage.session.get = async keys => {
    if (keys === "tabShareTarget") return {};
    reads.push(keys);
    return { "temporaryVolume:1": { hostname: "example.test", volume: 145 } };
  };
  e.notify({maxVolume: {oldValue: 500, newValue: 160}}, "local");
  for (let i=0; i<20 && e.messages.length<30; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(e.messages.length, 30);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].length, 30);
  assert.equal(e.messages.find(row => row.id === 1).message.settings.volume, 145);
  assert.equal(e.messages.find(row => row.id === 3).message.settings.volume, 160);
});

test("site edits notify only matching domains, including aliases and removed exclusions", async () => {
  const e = environment();
  e.notify({ domains: {
    oldValue: { "www.example.test": 130, "global.test": {volume:400,useGlobal:true} },
    newValue: { "www.example.test": 240, "global.test": {volume:400,useGlobal:true} }
  } }, "local");
  for (let i=0; i<10; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(e.messages.length, 15);
  assert.ok(e.messages.every(row => row.id % 2));
  e.messages.length = 0;
  e.notify({ excludedDomains: {oldValue:["global.test"], newValue:[]} }, "local");
  for (let i=0; i<10; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(e.messages.length, 15);
  assert.ok(e.messages.every(row => !(row.id % 2)));
});
